// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

/**
 * videoPresets.ts — Model-Aware Video Quality Abstraction Layer
 * =============================================================
 * Translates simple user controls (Fast/Balanced/Cinematic/Max, length, strength, seed)
 * into the exact backend parameters each model needs. Users never see steps, CFG, or frame counts.
 */

export type VideoMode = 'preview' | 'balanced' | 'quality' | 'cinematic';
export type VideoLength = 3 | 5 | 8 | 12;

export interface VideoSettings {
  numSteps: number;
  numFrames: number;
  fps: number;
  guidance: number | null;
  seed: number;             // -1 = random
}

interface ModePreset {
  steps: number;
  guidanceMid: number | null; // null = model doesn't use CFG
  label: string;
  description: string;
  estimatedVram: string;
  estimatedTime: string;
}

export interface VideoModelProfile {
  key: string;
  displayName: string;
  defaultFps: number;
  maxLengthSec: number;        // longest clip this model can generate
  guidanceRange: [number, number] | null;   // null = no CFG
  modes: Record<VideoMode, ModePreset>;
  tooltips: {
    mode: string;
    length: string;
    promptStrength: string;
    seed: string;
    steps: string;
    fps: string;
  };
}

// ── Per-model profiles ────────────────────────────────────────────────────────

const PROFILES: VideoModelProfile[] = [
  {
    key: 'cogvideox',
    displayName: 'CogVideoX',
    defaultFps: 8,
    maxLengthSec: 6,
    guidanceRange: [3.0, 10.0],
    modes: {
      preview:  { steps: 20, guidanceMid: 5.0, label: '⚡ Fast',     description: 'Quick draft. Good for testing prompts.',             estimatedVram: '6 GB',   estimatedTime: '~2 min' },
      balanced: { steps: 35, guidanceMid: 6.0, label: '⚖ Balanced', description: 'Good quality without the wait.',                     estimatedVram: '8 GB',   estimatedTime: '~5 min' },
      quality:  { steps: 50, guidanceMid: 7.0, label: '✦ Quality',  description: 'Sharp detail and stable motion.',                    estimatedVram: '10 GB',  estimatedTime: '~8 min' },
      cinematic:{ steps: 70, guidanceMid: 8.0, label: '🎬 Cinematic','description': 'Maximum detail. Best for final export.',           estimatedVram: '12 GB',  estimatedTime: '~12 min'},
    },
    tooltips: {
      mode:           'Controls render detail, sharpness, and stability. Higher quality takes longer and uses more VRAM. CogVideoX is a compact model — even Cinematic runs on a mid-range GPU.',
      length:         'How many seconds of video to generate. CogVideoX supports up to 6 seconds.',
      promptStrength: 'Controls how closely the video follows your text prompt. Higher = more accurate to your description, but can feel rigid. Balanced is recommended for most prompts.',
      seed:           'A seed number makes generation repeatable. Same prompt + same seed = same video. Use Random to explore variations.',
      steps:          'The number of denoising steps. More steps = more refined details but slower generation. Range 20–80 is typical for CogVideoX.',
      fps:            'Frames per second for the output video. CogVideoX defaults to 8 fps — the model was trained at this rate.',
    },
  },
  {
    key: 'wan',
    displayName: 'Wan 2.1',
    defaultFps: 16,
    maxLengthSec: 12,
    guidanceRange: [3.0, 8.0],
    modes: {
      preview:  { steps: 20, guidanceMid: 4.5, label: '⚡ Fast',     description: 'Quick draft. Good for testing prompts.',             estimatedVram: '6 GB',   estimatedTime: '~4 min' },
      balanced: { steps: 32, guidanceMid: 5.5, label: '⚖ Balanced', description: 'Good quality without the wait.',                     estimatedVram: '10 GB',  estimatedTime: '~8 min' },
      quality:  { steps: 45, guidanceMid: 6.0, label: '✦ Quality',  description: 'Sharp detail and stable motion.',                    estimatedVram: '14 GB',  estimatedTime: '~15 min'},
      cinematic:{ steps: 60, guidanceMid: 7.0, label: '🎬 Cinematic','description': 'Maximum detail. Best for final export.',           estimatedVram: '20 GB',  estimatedTime: '~25 min'},
    },
    tooltips: {
      mode:           'Controls render quality across steps, resolution, and frame count. Wan 2.1 is a powerful open model — Cinematic mode requires 20 GB+ VRAM. Use Balanced on a 12 GB card.',
      length:         'How many seconds of video to generate. Wan 2.1 supports up to 12 seconds. Longer clips require more VRAM and generation time.',
      promptStrength: 'Controls how closely the video follows your text prompt. Too low and the model may ignore details. Too high and motion may look stiff. 3–4 out of 5 is the sweet spot for Wan 2.1.',
      seed:           'A seed number makes generation repeatable. Same prompt + same seed = same video. Use Random to explore variations.',
      steps:          'The number of denoising steps. Wan 2.1 recommended range is 20–60. Above 60 gives diminishing returns.',
      fps:            'Frames per second for output. Wan 2.1 was trained at 16 fps. Higher fps increases total frames and generation time.',
    },
  },
  {
    key: 'ltx',
    displayName: 'LTX-Video',
    defaultFps: 24,
    maxLengthSec: 4,
    guidanceRange: [1.5, 6.0],
    modes: {
      preview:  { steps: 20, guidanceMid: 2.0, label: '⚡ Fast',     description: 'Very fast generation. LTX is optimized for speed.',  estimatedVram: '4 GB',   estimatedTime: '~1 min' },
      balanced: { steps: 35, guidanceMid: 3.0, label: '⚖ Balanced', description: 'Great quality/speed ratio. LTX shines here.',         estimatedVram: '6 GB',   estimatedTime: '~2 min' },
      quality:  { steps: 50, guidanceMid: 3.5, label: '✦ Quality',  description: 'Sharp output. Still faster than other models.',        estimatedVram: '8 GB',   estimatedTime: '~4 min' },
      cinematic:{ steps: 65, guidanceMid: 4.5, label: '🎬 Cinematic','description': 'Maximum detail from LTX-Video.',                   estimatedVram: '10 GB',  estimatedTime: '~6 min' },
    },
    tooltips: {
      mode:           'LTX-Video is the fastest self-hosted video model. Even Cinematic mode is faster than other models at Balanced. Ideal for quick iteration and draft previews.',
      length:         'LTX-Video currently supports clips up to 4 seconds. Short and fast is where this model excels.',
      promptStrength: 'Controls adherence to your text prompt. LTX-Video uses a lower guidance range than other models — keep this at 2–3 for natural-looking results.',
      seed:           'A seed number makes generation repeatable. Same prompt + same seed = same video. Use Random to explore variations.',
      steps:          'LTX-Video is efficient at 25–50 steps. Going above 65 rarely improves quality significantly.',
      fps:            'LTX-Video was trained at 24 fps, giving smooth motion at shorter durations.',
    },
  },
  {
    key: 'hunyuan',
    displayName: 'HunyuanVideo',
    defaultFps: 15,
    maxLengthSec: 8,
    guidanceRange: null,   // HunyuanVideo uses flow_shift, not CFG
    modes: {
      preview:  { steps: 20, guidanceMid: null, label: '⚡ Fast',     description: 'Quick test. Hunyuan loads slowly but generates fast.', estimatedVram: '20 GB',  estimatedTime: '~5 min' },
      balanced: { steps: 30, guidanceMid: null, label: '⚖ Balanced', description: 'Good quality. Recommended for most use cases.',          estimatedVram: '24 GB',  estimatedTime: '~10 min'},
      quality:  { steps: 40, guidanceMid: null, label: '✦ Quality',  description: 'High detail. Requires a top-tier GPU.',                   estimatedVram: '32 GB',  estimatedTime: '~18 min'},
      cinematic:{ steps: 50, guidanceMid: null, label: '🎬 Cinematic','description': 'Maximum quality from a 13B parameter model.',          estimatedVram: '40 GB+', estimatedTime: '~30 min'},
    },
    tooltips: {
      mode:           'HunyuanVideo is Tencent\'s large-scale open video model (13B parameters). It does not use a traditional CFG scale — quality is controlled entirely by step count and prompt quality. Requires 20–40 GB+ VRAM.',
      length:         'HunyuanVideo supports up to 8 seconds at 15 fps. Longer clips scale VRAM usage significantly.',
      promptStrength: 'HunyuanVideo does not use a guidance scale (CFG). Prompt adherence is controlled by how you write the prompt itself — be specific and descriptive for best results.',
      seed:           'A seed number makes generation repeatable. Same prompt + same seed = same video. Use Random to explore variations.',
      steps:          'HunyuanVideo uses 20–50 steps. Unlike smaller models, it benefits noticeably from higher step counts due to its 13B parameter size.',
      fps:            'HunyuanVideo outputs at 15 fps. Frame count scales proportionally with the selected duration.',
    },
  },
];

// ── Lookup helpers ────────────────────────────────────────────────────────────

export function detectModelKey(modelName: string): string {
  const n = modelName.toLowerCase().replace(/[-_\s]/g, '');
  if (n.includes('cogvideo'))  return 'cogvideox';
  if (n.includes('wan'))       return 'wan';
  if (n.includes('ltx'))       return 'ltx';
  if (n.includes('hunyuan'))   return 'hunyuan';
  return 'cogvideox';
}

export function getProfile(modelName: string): VideoModelProfile {
  const key = detectModelKey(modelName);
  return PROFILES.find(p => p.key === key) ?? PROFILES[0];
}

// ── Settings resolver ─────────────────────────────────────────────────────────

/**
 * Translate user controls → backend VideoSettings.
 * guidanceIdx: 1 (Loose) – 5 (Accurate), mapped to model's guidanceRange.
 */
export function resolveSettings(
  profile: VideoModelProfile,
  mode: VideoMode,
  lengthSec: VideoLength,
  guidanceIdx: number,      // 1-5
  seed: number,
  proOverride?: Partial<VideoSettings>,
): VideoSettings {
  if (proOverride && Object.keys(proOverride).length > 0) {
    const preset = profile.modes[mode];
    return {
      numSteps:  proOverride.numSteps  ?? preset.steps,
      numFrames: proOverride.numFrames ?? Math.round(profile.defaultFps * Math.min(lengthSec, profile.maxLengthSec)),
      fps:       proOverride.fps       ?? profile.defaultFps,
      guidance:  proOverride.guidance  ?? preset.guidanceMid,
      seed,
    };
  }

  const preset   = profile.modes[mode];
  const clampSec = Math.min(lengthSec, profile.maxLengthSec);
  const fps      = profile.defaultFps;
  const frames   = Math.round(fps * clampSec);

  let guidance: number | null = null;
  if (profile.guidanceRange !== null && preset.guidanceMid !== null) {
    const [lo, hi] = profile.guidanceRange;
    // idx 1 = lo, 3 = mid, 5 = hi
    const t = (guidanceIdx - 1) / 4;
    guidance = parseFloat((lo + t * (hi - lo)).toFixed(1));
  }

  return { numSteps: preset.steps, numFrames: frames, fps, guidance, seed };
}

export const VIDEO_LENGTHS: VideoLength[] = [3, 5, 8, 12];
export const VIDEO_MODES: VideoMode[]     = ['preview', 'balanced', 'quality', 'cinematic'];

