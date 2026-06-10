// Copyright (c) 2026 Doug Trier / Trier OS. All Rights Reserved.

import {
  getCoeSurfaceContextSync,
  type CoeSurfaceContext,
  type CoeSurfacePermissionMode,
} from './coeSurfaceContract';
import {
  buildCoePermissionBlockedMessage,
  modeAllowsCoeAction,
} from './coePermissionModeContract';

export const COE_CAPABILITY_HANDOFF_STATUSES = [
  'progress',
  'completed',
  'failed',
  'partial',
  'needs_user_decision',
] as const;

export type CoeCapabilityHandoffStatus = typeof COE_CAPABILITY_HANDOFF_STATUSES[number];

export type CoeCapabilityTaskType =
  | 'image_generation'
  | 'video_generation'
  | 'document_creation'
  | 'transcription'
  | 'code_editing'
  | 'project_audit'
  | 'web_browsing'
  | 'music_creation'
  | 'voice_work'
  | 'game_play'
  | 'os_action'
  | 'provider_model_onboarding';

export type CoeCapabilityAvailability =
  | 'available'
  | 'unavailable'
  | 'requires_setup'
  | 'disabled'
  | 'not_configured';

export type CoeDelegationPath = 'answer_directly' | 'delegate' | 'explain_unavailable';

export interface CoeCapabilityInputRequirement {
  name: string;
  label: string;
  required: boolean;
  description: string;
}

export interface CoeCapability {
  id: string;
  name: string;
  description: string;
  aliases: string[];
  taskTypes: CoeCapabilityTaskType[];
  requiredInputs: CoeCapabilityInputRequirement[];
  outputTypes: string[];
  permissionLevel: CoeSurfacePermissionMode;
  availability: CoeCapabilityAvailability;
  safeFailureMessage: string;
  requiresConfirmation: boolean;
  confirmationReasons: string[];
  primarySurfaceId: string;
  surfaces: string[];
  priority: number;
}

export interface CoeDelegationPlanOptions {
  surfaceId?: string;
  activeTab?: string;
  surfaceContext?: CoeSurfaceContext;
  selectedBrainId?: string;
  selectedBrainLabel?: string;
  selectedBrainMode?: string;
  permissionMode?: CoeSurfacePermissionMode;
  confirmed?: boolean;
  now?: string;
}

export interface CoeDelegationContext {
  originalUserIntent: string;
  activeSurfaceContext: CoeSurfaceContext;
  selectedBrain: {
    id?: string;
    label?: string;
    mode?: string;
  };
  permissionMode: CoeSurfacePermissionMode;
  requestedAt: string;
}

export interface CoeCapabilityHandoffResult {
  status: CoeCapabilityHandoffStatus;
  capabilityId: string;
  capabilityName: string;
  message: string;
  progressPercent?: number;
  output?: unknown;
  partialOutput?: unknown;
  failureReason?: string;
  nextUserDecision?: string;
  safeUserMessage: string;
}

export interface CoeDelegationDecision {
  path: CoeDelegationPath;
  taskType: CoeCapabilityTaskType | null;
  capability: CoeCapability | null;
  alternatives: CoeCapability[];
  unavailableCapabilities: CoeCapability[];
  context: CoeDelegationContext;
  confirmationRequired: boolean;
  confirmationSatisfied: boolean;
  reason: string;
  safeUserMessage: string;
  handoff: CoeCapabilityHandoffResult | null;
  permissionBlocked: boolean;
}

export interface CoeCapabilityDecisionSummary {
  path: CoeDelegationPath;
  taskType: CoeCapabilityTaskType | null;
  capabilityId?: string;
  capabilityName?: string;
  primarySurfaceId?: string;
  confirmationRequired: boolean;
  confirmationSatisfied: boolean;
  originalUserIntent: string;
  activeSurfaceId: string;
  activeSurfaceLabel: string;
  selectedBrainLabel?: string;
  permissionMode: CoeSurfacePermissionMode;
  safeUserMessage: string;
  visibleStatus: string;
  permissionBlocked: boolean;
  handoffStatus?: CoeCapabilityHandoffStatus;
  unavailableReason?: string;
  alternatives: Array<{ id: string; name: string; availability: CoeCapabilityAvailability }>;
}

const TASK_KEYWORDS: Record<CoeCapabilityTaskType, string[]> = {
  image_generation: [
    'generate image',
    'create image',
    'make an image',
    'make image',
    'draw',
    'illustration',
    'picture',
    'photo',
    'logo',
    'remove background',
    'image prompt',
  ],
  video_generation: [
    'generate video',
    'create video',
    'make a video',
    'make video',
    'animate',
    'video clip',
    'movie',
    'render video',
  ],
  document_creation: [
    'document',
    'save as document',
    'word doc',
    'report',
    'pdf',
    'write this up',
    'create a file',
  ],
  transcription: [
    'transcribe',
    'transcription',
    'dictate',
    'speech to text',
    'voice note',
    'write down what i say',
  ],
  code_editing: [
    'code',
    'fix bug',
    'implement',
    'refactor',
    'component',
    'typescript',
    'monaco',
    'ide',
  ],
  project_audit: [
    'audit',
    'full audit',
    'scan codebase',
    'runtime failure',
    'dead code',
    'missing tests',
    'build failure',
  ],
  web_browsing: [
    'browse',
    'browser',
    'web page',
    'website',
    'open url',
    'search the web',
    'internet',
  ],
  music_creation: [
    'music',
    'song',
    'lyrics',
    'melody',
    'beat',
    'style prompt',
    'instrumental',
  ],
  voice_work: [
    'voice',
    'tts',
    'text to speech',
    'speak slower',
    'wake word',
    'clone voice',
    'audio pipeline',
  ],
  game_play: [
    'play game',
    'play with me',
    'play against me',
    'game coach',
    'coach me',
    'suggest a move',
    'narrate game',
    'explain game rules',
    'rules of the game',
    'chess',
    'wordle',
    'blackjack',
    'battleship',
    'mastermind',
    'uno',
    'monopoly',
  ],
  os_action: [
    'open app',
    'launch app',
    'open windows',
    'system setting',
    'run program',
    'install',
    'start service',
    'photoshop',
    'notepad',
    'calculator',
    'chrome',
    'edge',
    'blender',
    'gimp',
    'davinci',
    'word',
    'excel',
  ],
  provider_model_onboarding: [
    'set up ai',
    'setup ai',
    'add provider',
    'connect provider',
    'api key',
    'provider setup',
    'model onboarding',
    'i want chatgpt',
    'i want claude',
    'i want gemini',
    'local model recommendation',
  ],
};

export const DEFAULT_COE_CAPABILITIES: CoeCapability[] = [
  {
    id: 'settings.provider-model-onboarding',
    name: 'Provider and Model Onboarding',
    description: 'Guides users through provider keys, local runtimes, model downloads, readiness validation, and pending-intent continuation while keeping Settings authoritative.',
    aliases: ['provider setup', 'model onboarding', 'set up ai', 'add api key', 'connect chatgpt'],
    taskTypes: ['provider_model_onboarding'],
    requiredInputs: [{ name: 'desired_capability', label: 'Desired capability', required: true, description: 'The model, provider, or capability the user wants to activate.' }],
    outputTypes: ['setup plan', 'readiness status', 'provider guidance'],
    permissionLevel: 'guide',
    availability: 'available',
    safeFailureMessage: 'Guided onboarding can explain what is missing, but Settings remains the only canonical place to store keys, runtimes, and model paths.',
    requiresConfirmation: true,
    confirmationReasons: ['May open external provider pages', 'May save API keys through Settings', 'May download large models', 'May spend provider credits after setup'],
    primarySurfaceId: 'settings',
    surfaces: ['settings', 'ai', 'agents', 'catalog', 'openrouter'],
    priority: 110,
  },
  {
    id: 'picture-editor.image-generation',
    name: 'Picture Editor / Image Studio',
    description: 'Routes image generation, editing, background removal, and visual prompt work to the Picture Editor surface.',
    aliases: ['image generator', 'picture editor', 'image studio', 'make a picture', 'draw an image'],
    taskTypes: ['image_generation'],
    requiredInputs: [{ name: 'prompt', label: 'Image prompt', required: true, description: 'What the user wants to create or edit.' }],
    outputTypes: ['image', 'png', 'jpeg', 'webp'],
    permissionLevel: 'draft',
    availability: 'available',
    safeFailureMessage: 'Image work can be routed to Picture Editor, but generation must wait for user confirmation and an available image engine.',
    requiresConfirmation: true,
    confirmationReasons: ['Creates or edits image files', 'May run a GPU/API generation job', 'May spend credits or local compute'],
    primarySurfaceId: 'piceditor',
    surfaces: ['piceditor'],
    priority: 100,
  },
  {
    id: 'video-editor.video-generation',
    name: 'Video Editor / Video Studio',
    description: 'Routes video generation, animation, clipping, and render requests to the Video Editor surface.',
    aliases: ['video generator', 'video editor', 'make a video', 'animate this', 'render a clip'],
    taskTypes: ['video_generation'],
    requiredInputs: [{ name: 'prompt', label: 'Video prompt', required: true, description: 'What the user wants the video to show or do.' }],
    outputTypes: ['video', 'mp4', 'webm', 'timeline'],
    permissionLevel: 'draft',
    availability: 'available',
    safeFailureMessage: 'Video work can be routed to Video Editor, but rendering must wait for user confirmation and an available video engine.',
    requiresConfirmation: true,
    confirmationReasons: ['Creates or edits video files', 'May run a long render job', 'May spend credits or local compute'],
    primarySurfaceId: 'editor',
    surfaces: ['editor'],
    priority: 100,
  },
  {
    id: 'doc-creator.document-creation',
    name: 'Doc Creator',
    description: 'Routes document drafting, reports, diagrams, and exportable writing tasks to Doc Creator.',
    aliases: ['document creator', 'doc creator', 'make a report', 'write a document'],
    taskTypes: ['document_creation'],
    requiredInputs: [{ name: 'brief', label: 'Document brief', required: true, description: 'The content, structure, or topic the document should cover.' }],
    outputTypes: ['markdown', 'docx', 'pdf', 'diagram'],
    permissionLevel: 'draft',
    availability: 'available',
    safeFailureMessage: 'Document creation is available, but saving/exporting files requires confirmation.',
    requiresConfirmation: true,
    confirmationReasons: ['Creates files', 'May export to disk', 'May change project documents'],
    primarySurfaceId: 'doccreator',
    surfaces: ['doccreator'],
    priority: 95,
  },
  {
    id: 'voice.transcription',
    name: 'Voice and Document Dictation',
    description: 'Routes transcription, dictation cleanup, and save-as-document requests to Doc Creator, with Voice Studio available for audio setup.',
    aliases: ['transcriber', 'speech to text', 'dictation', 'write down audio', 'voice note document'],
    taskTypes: ['transcription'],
    requiredInputs: [{ name: 'audio_or_text', label: 'Audio or dictated text', required: true, description: 'The source that should be transcribed or cleaned up.' }],
    outputTypes: ['text', 'markdown', 'transcript'],
    permissionLevel: 'draft',
    availability: 'available',
    safeFailureMessage: 'Dictation can be routed to Doc Creator, but saving or exporting the transcript requires confirmation.',
    requiresConfirmation: true,
    confirmationReasons: ['May create transcript files', 'May process local audio'],
    primarySurfaceId: 'doccreator',
    surfaces: ['voice', 'doccreator'],
    priority: 90,
  },
  {
    id: 'ide.code-editing',
    name: 'IDE Code Agent',
    description: 'Routes coding, refactoring, and implementation requests to the IDE surface and its review/apply path.',
    aliases: ['code agent', 'ide agent', 'write code', 'fix code'],
    taskTypes: ['code_editing'],
    requiredInputs: [{ name: 'request', label: 'Coding request', required: true, description: 'The code change or investigation the user wants.' }],
    outputTypes: ['patch', 'code', 'diagnostics'],
    permissionLevel: 'draft',
    availability: 'available',
    safeFailureMessage: 'Code edits can be drafted in the IDE, but writing files or running commands requires confirmation.',
    requiresConfirmation: true,
    confirmationReasons: ['May change project files', 'May run commands', 'May affect build state'],
    primarySurfaceId: 'ide',
    surfaces: ['ide'],
    priority: 90,
  },
  {
    id: 'ide.project-audit',
    name: 'IDE Audit Agent',
    description: 'Routes codebase audits and failure discovery work to the IDE audit workflow.',
    aliases: ['audit agent', 'project auditor', 'full audit', 'codebase scan'],
    taskTypes: ['project_audit'],
    requiredInputs: [{ name: 'audit_goal', label: 'Audit goal', required: true, description: 'The exact audit scope and success criteria.' }],
    outputTypes: ['audit log', 'task list', 'findings'],
    permissionLevel: 'draft',
    availability: 'available',
    safeFailureMessage: 'Project audit can be routed to the IDE audit workflow, but file writes and commands require confirmation.',
    requiresConfirmation: true,
    confirmationReasons: ['May scan many files', 'May run test/build commands', 'May produce reports on disk'],
    primarySurfaceId: 'ide',
    surfaces: ['ide'],
    priority: 95,
  },
  {
    id: 'webview.web-browsing',
    name: 'AI WebView Browser',
    description: 'Routes website, browsing, page-reading, page-summary, and guided web-surface tasks to AI WebView with explicit inspect/action permissions.',
    aliases: ['browser', 'webview', 'internet page', 'open website', 'summarize page', 'inspect page', 'read webpage'],
    taskTypes: ['web_browsing'],
    requiredInputs: [{ name: 'url_or_query', label: 'URL or query', required: true, description: 'The page or web task the user wants.' }],
    outputTypes: ['page summary', 'navigation state', 'web findings'],
    permissionLevel: 'guide',
    availability: 'available',
    safeFailureMessage: 'Web browsing can be routed to AI WebView, but page inspection and page actions require explicit user approval.',
    requiresConfirmation: false,
    confirmationReasons: ['External sites may load dynamic content'],
    primarySurfaceId: 'webview',
    surfaces: ['webview'],
    priority: 85,
  },
  {
    id: 'music.music-creation',
    name: 'Music Studio',
    description: 'Routes lyrics, styles, song prompts, and music generation work to Music Studio.',
    aliases: ['music studio', 'song maker', 'lyrics writer', 'ace step'],
    taskTypes: ['music_creation'],
    requiredInputs: [{ name: 'music_brief', label: 'Music brief', required: true, description: 'Genre, lyrics, style, or arrangement request.' }],
    outputTypes: ['lyrics', 'style prompt', 'audio'],
    permissionLevel: 'draft',
    availability: 'available',
    safeFailureMessage: 'Music work can be routed to Music Studio, but generation/export requires confirmation.',
    requiresConfirmation: true,
    confirmationReasons: ['May run local generation', 'May create audio files', 'May use significant compute'],
    primarySurfaceId: 'music',
    surfaces: ['music'],
    priority: 90,
  },
  {
    id: 'voice.voice-work',
    name: 'Voice Studio',
    description: 'Routes voice model, TTS, wake-word, and audio-pipeline requests to Voice Studio.',
    aliases: ['voice studio', 'tts', 'wake word', 'voice clone'],
    taskTypes: ['voice_work'],
    requiredInputs: [{ name: 'voice_request', label: 'Voice request', required: true, description: 'The voice or audio behavior the user wants.' }],
    outputTypes: ['voice settings', 'audio', 'tts profile'],
    permissionLevel: 'draft',
    availability: 'available',
    safeFailureMessage: 'Voice work can be routed to Voice Studio, but model downloads, cloning, and file writes require confirmation.',
    requiresConfirmation: true,
    confirmationReasons: ['May download models', 'May process voice samples', 'May create audio files'],
    primarySurfaceId: 'voice',
    surfaces: ['voice'],
    priority: 85,
  },
  {
    id: 'colosseum.game-play',
    name: 'AI Colosseum Play Mode',
    description: 'Routes game play, coaching, narration, and rules explanation requests to AI Colosseum Play mode.',
    aliases: ['play mode', 'game coach', 'play chess', 'play wordle', 'play against coe'],
    taskTypes: ['game_play'],
    requiredInputs: [{ name: 'play_request', label: 'Play request', required: true, description: 'The game, role, rule question, or move-coaching request.' }],
    outputTypes: ['game state', 'move suggestion', 'rules explanation', 'play role'],
    permissionLevel: 'play',
    availability: 'available',
    safeFailureMessage: 'COE Play mode is available in AI Colosseum, but moves are limited to legal game actions inside the active match.',
    requiresConfirmation: false,
    confirmationReasons: ['Submitting a game move changes match state and may still require move-level confirmation'],
    primarySurfaceId: 'colosseum',
    surfaces: ['colosseum'],
    priority: 88,
  },
  {
    id: 'os.os-action',
    name: 'OS Action Bridge',
    description: 'Routes operating-system actions only when a governed OS action bridge is available.',
    aliases: ['open app', 'launch program', 'windows action', 'system action'],
    taskTypes: ['os_action'],
    requiredInputs: [{ name: 'target', label: 'App or system target', required: true, description: 'The exact app, setting, or OS action requested.' }],
    outputTypes: ['os action request', 'approval prompt'],
    permissionLevel: 'do',
    availability: 'requires_setup',
    safeFailureMessage: 'OS actions are not delegated automatically yet. More AI needs a governed OS action bridge with app-name resolution and approval.',
    requiresConfirmation: true,
    confirmationReasons: ['Launches external apps', 'May change system state', 'Requires privilege and app-name validation'],
    primarySurfaceId: 'apps',
    surfaces: ['apps', 'settings'],
    priority: 70,
  },
];

function normalizeText(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').replace(/\s+/g, ' ').trim();
}

function scoreTask(text: string, taskType: CoeCapabilityTaskType): number {
  const normalized = normalizeText(text);
  const tokens = new Set(normalized.split(' ').filter(Boolean));
  return TASK_KEYWORDS[taskType].reduce((score, keyword) => {
    const normalizedKeyword = normalizeText(keyword);
    if (!normalizedKeyword) return score;
    if (normalized === normalizedKeyword) return score + 10;
    if (!normalizedKeyword.includes(' ')) return score + (tokens.has(normalizedKeyword) ? 5 : 0);
    if (normalized.includes(normalizedKeyword)) return score + 5;
    const allWordsPresent = normalizedKeyword.split(' ').every((word) => normalized.includes(word));
    return score + (allWordsPresent && normalizedKeyword.includes(' ') ? 2 : 0);
  }, 0);
}

function isCapabilityAvailable(capability: CoeCapability): boolean {
  return capability.availability === 'available';
}

function sortCapabilities(capabilities: CoeCapability[]): CoeCapability[] {
  return [...capabilities].sort((a, b) => b.priority - a.priority || a.name.localeCompare(b.name));
}

function needsConfirmation(capability: CoeCapability): boolean {
  return capability.requiresConfirmation ||
    capability.permissionLevel === 'do' ||
    capability.confirmationReasons.some((reason) =>
      /create|spend|run|launch|external|file|project|system|download|render/i.test(reason),
    );
}

function safeUnavailableMessage(taskType: CoeCapabilityTaskType, candidates: CoeCapability[]): string {
  if (candidates.length === 0) {
    return `COE recognized a ${taskType.replace(/_/g, ' ')} request, but no capability is registered for that task yet.`;
  }
  const details = candidates
    .map((capability) => `${capability.name} is ${capability.availability}: ${capability.safeFailureMessage}`)
    .join(' ');
  return `COE found a ${taskType.replace(/_/g, ' ')} route, but no safe capability is available right now. ${details}`;
}

function buildHandoffResult(
  capability: CoeCapability,
  context: CoeDelegationContext,
  confirmationRequired: boolean,
  confirmationSatisfied: boolean,
): CoeCapabilityHandoffResult {
  if (confirmationRequired && !confirmationSatisfied) {
    return {
      status: 'needs_user_decision',
      capabilityId: capability.id,
      capabilityName: capability.name,
      message: `COE prepared a handoff to ${capability.name} and is waiting for confirmation.`,
      nextUserDecision: capability.confirmationReasons.join('; '),
      safeUserMessage: `COE can hand this to ${capability.name}, but needs confirmation first because: ${capability.confirmationReasons.join('; ')}.`,
    };
  }

  return {
    status: 'progress',
    capabilityId: capability.id,
    capabilityName: capability.name,
    message: `COE handed this to ${capability.name}.`,
    progressPercent: 0,
    safeUserMessage: `COE handed this to ${capability.name} using ${context.activeSurfaceContext.surfaceLabel} context.`,
  };
}

export class CoeCapabilityRegistry {
  private readonly capabilities = new Map<string, CoeCapability>();

  constructor(capabilities: CoeCapability[] = DEFAULT_COE_CAPABILITIES) {
    for (const capability of capabilities) this.registerCapability(capability);
  }

  registerCapability(capability: CoeCapability): () => void {
    this.capabilities.set(capability.id, capability);
    return () => this.unregisterCapability(capability.id);
  }

  unregisterCapability(capabilityId: string): void {
    this.capabilities.delete(capabilityId);
  }

  getCapability(capabilityId: string): CoeCapability | null {
    return this.capabilities.get(capabilityId) ?? null;
  }

  listCapabilities(): CoeCapability[] {
    return sortCapabilities([...this.capabilities.values()]);
  }

  findCapabilitiesForTask(taskType: CoeCapabilityTaskType): CoeCapability[] {
    return sortCapabilities(this.listCapabilities().filter((capability) => capability.taskTypes.includes(taskType)));
  }

  classifyIntent(userIntent: string): CoeCapabilityTaskType | null {
    const scores = Object.keys(TASK_KEYWORDS)
      .map((taskType) => ({
        taskType: taskType as CoeCapabilityTaskType,
        score: scoreTask(userIntent, taskType as CoeCapabilityTaskType),
      }))
      .filter((entry) => entry.score > 0)
      .sort((a, b) => b.score - a.score || a.taskType.localeCompare(b.taskType));
    return scores[0]?.taskType ?? null;
  }

  planDelegation(userIntent: string, options: CoeDelegationPlanOptions = {}): CoeDelegationDecision {
    const originalUserIntent = userIntent.trim();
    const surfaceId = options.surfaceId ?? options.activeTab ?? 'chat';
    const activeSurfaceContext = options.surfaceContext ?? getCoeSurfaceContextSync(surfaceId, options.activeTab ?? surfaceId);
    const context: CoeDelegationContext = {
      originalUserIntent,
      activeSurfaceContext,
      selectedBrain: {
        id: options.selectedBrainId,
        label: options.selectedBrainLabel,
        mode: options.selectedBrainMode,
      },
      permissionMode: options.permissionMode ?? 'ask',
      requestedAt: options.now ?? new Date().toISOString(),
    };

    const taskType = originalUserIntent ? this.classifyIntent(originalUserIntent) : null;
    if (!taskType) {
      return {
        path: 'answer_directly',
        taskType: null,
        capability: null,
        alternatives: [],
        unavailableCapabilities: [],
        context,
        confirmationRequired: false,
        confirmationSatisfied: true,
        reason: 'No specialist capability matched the user request.',
        safeUserMessage: 'COE can answer this directly with the selected model and current screen context.',
        handoff: null,
        permissionBlocked: false,
      };
    }

    const candidates = this.findCapabilitiesForTask(taskType);
    const available = candidates.find(isCapabilityAvailable) ?? null;
    const unavailableCapabilities = candidates.filter((capability) => !isCapabilityAvailable(capability));
    if (!available) {
      const message = safeUnavailableMessage(taskType, candidates);
      return {
        path: 'explain_unavailable',
        taskType,
        capability: null,
        alternatives: [],
        unavailableCapabilities,
        context,
        confirmationRequired: false,
        confirmationSatisfied: true,
        reason: message,
        safeUserMessage: message,
        handoff: null,
        permissionBlocked: false,
      };
    }

    if (!modeAllowsCoeAction(context.permissionMode, available.permissionLevel)) {
      const message = buildCoePermissionBlockedMessage(context.permissionMode, available.permissionLevel, available.name);
      return {
        path: 'answer_directly',
        taskType,
        capability: available,
        alternatives: candidates.filter((capability) => capability.id !== available.id),
        unavailableCapabilities,
        context,
        confirmationRequired: false,
        confirmationSatisfied: true,
        reason: message,
        safeUserMessage: message,
        handoff: null,
        permissionBlocked: true,
      };
    }

    const confirmationRequired = needsConfirmation(available);
    const confirmationSatisfied = !confirmationRequired || options.confirmed === true;
    return {
      path: 'delegate',
      taskType,
      capability: available,
      alternatives: candidates.filter((capability) => capability.id !== available.id),
      unavailableCapabilities,
      context,
      confirmationRequired,
      confirmationSatisfied,
      reason: `Matched ${taskType.replace(/_/g, ' ')} request to ${available.name}.`,
      safeUserMessage: confirmationRequired && !confirmationSatisfied
        ? `COE can hand this to ${available.name}, but needs confirmation before any generation, file write, external app launch, or project-changing action.`
        : `COE handed this to ${available.name}.`,
      handoff: buildHandoffResult(available, context, confirmationRequired, confirmationSatisfied),
      permissionBlocked: false,
    };
  }
}

export const coeCapabilityRegistry = new CoeCapabilityRegistry();

export function planCoeCapabilityDelegation(
  userIntent: string,
  options: CoeDelegationPlanOptions = {},
): CoeDelegationDecision {
  return coeCapabilityRegistry.planDelegation(userIntent, options);
}

export function summarizeCoeDelegationDecision(decision: CoeDelegationDecision): CoeCapabilityDecisionSummary {
  const capability = decision.capability;
  const activeSurface = decision.context.activeSurfaceContext;
  const capabilityName = capability?.name;
  const visibleStatus = (() => {
    if (decision.permissionBlocked) return decision.safeUserMessage;
    if (decision.path === 'delegate' && capabilityName) {
      if (decision.confirmationRequired && !decision.confirmationSatisfied) {
        return `COE handed this to ${capabilityName} as a pending-confirmation handoff.`;
      }
      return `COE handed this to ${capabilityName}.`;
    }
    if (decision.path === 'explain_unavailable') return decision.safeUserMessage;
    return 'COE will answer directly with the selected model and screen context.';
  })();

  return {
    path: decision.path,
    taskType: decision.taskType,
    capabilityId: capability?.id,
    capabilityName,
    primarySurfaceId: capability?.primarySurfaceId,
    confirmationRequired: decision.confirmationRequired,
    confirmationSatisfied: decision.confirmationSatisfied,
    originalUserIntent: decision.context.originalUserIntent,
    activeSurfaceId: activeSurface.surfaceId,
    activeSurfaceLabel: activeSurface.surfaceLabel,
    selectedBrainLabel: decision.context.selectedBrain.label,
    permissionMode: decision.context.permissionMode,
    safeUserMessage: decision.safeUserMessage,
    visibleStatus,
    permissionBlocked: decision.permissionBlocked,
    handoffStatus: decision.handoff?.status,
    unavailableReason: decision.path === 'explain_unavailable' ? decision.reason : undefined,
    alternatives: decision.alternatives.map((capabilityItem) => ({
      id: capabilityItem.id,
      name: capabilityItem.name,
      availability: capabilityItem.availability,
    })),
  };
}

export function buildCoeCapabilityPromptBlock(summary: CoeCapabilityDecisionSummary | null | undefined): string {
  if (!summary) return '';
  const alternatives = summary.alternatives.length
    ? summary.alternatives.map((item) => `- ${item.name} (${item.availability})`).join('\n')
    : '- none';
  const actionRule = summary.path === 'delegate'
    ? 'Treat this as a COE capability handoff. Preserve the original user intent. Do not claim files, images, videos, browser actions, OS actions, or project changes are complete unless a real tool/action result says so.'
    : summary.permissionBlocked
      ? 'Explain that the selected COE permission mode blocks this capability. Do not start a handoff or claim the action was performed.'
    : summary.path === 'explain_unavailable'
      ? 'Explain what capability is missing or unavailable. Do not fake success.'
      : 'Answer directly using screen context. Do not invent a specialist handoff.';

  return `

COE CAPABILITY ROUTING
- Path: ${summary.path}
- Task type: ${summary.taskType ?? 'none'}
- Capability: ${summary.capabilityName ?? 'none'}
- Handoff status: ${summary.handoffStatus ?? 'none'}
- Permission mode: ${summary.permissionMode}
- Confirmation required: ${summary.confirmationRequired ? 'yes' : 'no'}
- Confirmation satisfied: ${summary.confirmationSatisfied ? 'yes' : 'no'}
- Original user intent: ${summary.originalUserIntent}
- Active surface: ${summary.activeSurfaceLabel} (${summary.activeSurfaceId})
- Selected brain: ${summary.selectedBrainLabel ?? 'current Talk To model'}
- User-visible status: ${summary.visibleStatus}
Alternatives:
${alternatives}
Rule: ${actionRule}
`;
}

export function buildCoeCapabilityVisibleStatus(summary: CoeCapabilityDecisionSummary): string {
  return summary.visibleStatus;
}
