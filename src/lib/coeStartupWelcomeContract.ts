export const COE_ACTIVE_STORAGE_KEY = 'coe_active';
export const COE_BRAIN_MODE_STORAGE_KEY = 'coe_brain_mode';
export const COE_BRAIN_ID_STORAGE_KEY = 'coe_brain_id';

export const COE_STARTUP_WELCOME_EVENT = 'coe:startup-welcome';
export const COE_STARTUP_WELCOME_CHOICE_EVENT = 'coe:startup-welcome-choice';
export const COE_STARTUP_RESPONSE_TARGET_MS = 1000;

export const COE_STARTUP_RECEPTION_BRAIN_ID = 'bitnet';
export const COE_STARTUP_RECEPTION_BRAIN_LABEL = 'BitNet Reception Desk';

export const COE_STARTUP_SEEN_KEY = 'coe_startup_welcome_seen';
export const COE_STARTUP_DISMISSED_SESSION_KEY = 'coe_startup_welcome_dismissed_session';
export const COE_STARTUP_QUIET_MODE_KEY = 'coe_startup_welcome_quiet';
export const DUGBEE_QUIET_STORAGE_KEY = 'dugbee_quiet_until_wake';
export const DUGBEE_LEGACY_MUTE_STORAGE_KEY = 'bee_muted';
export const COE_STARTUP_RECENT_TASK_KEY = 'coe_startup_recent_task';
export const COE_STARTUP_ACTIVE_PROJECTS_KEY = 'coe_startup_active_projects';
export const COE_STARTUP_UNFINISHED_DOCS_KEY = 'coe_startup_unfinished_docs';
export const COE_STARTUP_CONFIGURED_CAPABILITIES_KEY = 'coe_startup_configured_capabilities';
export const COE_STARTUP_UNCONFIGURED_CAPABILITIES_KEY = 'coe_startup_unconfigured_capabilities';
export const COE_STARTUP_HARDWARE_SUMMARY_KEY = 'coe_startup_hardware_summary';

export type CoeStartupWelcomeChoiceId =
  | 'continue_last_task'
  | 'play_battleship'
  | 'compare_ai_models'
  | 'guided_tour'
  | 'build_something'
  | 'set_up_ai'
  | 'just_explore';

export interface CoeStartupWelcomeChoice {
  id: CoeStartupWelcomeChoiceId;
  label: string;
  description: string;
}

export interface CoeStartupWelcomeContext {
  userName?: string;
  hasSeenWelcome?: boolean;
  quietMode?: boolean;
  activeProjectNames?: string[];
  unfinishedDocumentNames?: string[];
  configuredCapabilities?: string[];
  unconfiguredCapabilities?: string[];
  hardwareSummary?: string;
  recentTaskLabel?: string;
  phraseSeed?: number;
}

export interface CoeStartupWelcomeModel {
  shouldShow: boolean;
  firstTime: boolean;
  title: string;
  body: string[];
  summary: string[];
  choices: CoeStartupWelcomeChoice[];
  speechText: string;
  responseTargetMs: number;
  receptionBrain: {
    brainId: string;
    label: string;
    defaultMode: 'dedicated';
  };
  safety: {
    actsWithoutExplicitIntent: false;
    writesDuringWelcome: false;
    callsProvidersDuringWelcome: false;
    mentionsCredentials: false;
  };
}

export interface CoeStartupChoiceAction {
  choiceId: CoeStartupWelcomeChoiceId;
  action:
    | 'dismiss'
    | 'guided_tour'
    | 'focus_prompt'
    | 'guided_onboarding'
    | 'play_battleship'
    | 'compare_ai_models'
    | 'continue_last_task';
  notice: string;
  speechText: string;
  commandText?: string;
  submitText?: string;
}

type StorageReader = (key: string) => string | null | undefined;
type StorageWriter = (key: string, value: string) => void;

const FIRST_TIME_CHOICES: CoeStartupWelcomeChoice[] = [
  {
    id: 'play_battleship',
    label: 'Play Battleship',
    description: 'Start a fast you-vs-computer game while DugBee can narrate if speech is on.',
  },
  {
    id: 'compare_ai_models',
    label: 'Compare AI Models',
    description: 'See how many model answers this computer can realistically compare.',
  },
  {
    id: 'set_up_ai',
    label: 'Set Up AI',
    description: 'DugBee opens the guided provider and model onboarding path.',
  },
  {
    id: 'guided_tour',
    label: 'Guided Tour',
    description: 'DugBee walks through the app surface by surface without setup.',
  },
  {
    id: 'build_something',
    label: 'Build Something',
    description: 'DugBee asks what you are trying to create and routes from there.',
  },
  {
    id: 'just_explore',
    label: 'Just Explore',
    description: 'Dismiss the welcome while COE stays available in the command bar.',
  },
];

const RETURNING_OPENERS = [
  'Welcome back',
  'Good to see you again',
  'DugBee is ready',
];

function uniqueClean(items: Array<string | null | undefined> | undefined, max = 4): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of items ?? []) {
    const clean = redactStartupWelcomeText(String(item ?? '').replace(/\s+/g, ' ').trim());
    if (!clean || seen.has(clean.toLowerCase())) continue;
    seen.add(clean.toLowerCase());
    out.push(clean);
    if (out.length >= max) break;
  }
  return out;
}

function safeParseList(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) return parsed.map(String);
  } catch {
    // Fall through to comma-separated parsing.
  }
  return raw.split(',').map(part => part.trim()).filter(Boolean);
}

export function redactStartupWelcomeText(text: string): string {
  return text
    .replace(/\bsk-[a-zA-Z0-9_-]{16,}\b/g, '[REDACTED_API_KEY]')
    .replace(/\b(?:api[_\s-]?key|token|secret|password)\s*[:=]\s*[^,\s;]+/gi, (match) => {
      const label = match.split(/[:=]/)[0]?.trim() || 'credential';
      return `${label}: [REDACTED_SECRET]`;
    });
}

export function readCoeStartupActiveState(read: StorageReader, write?: StorageWriter): boolean {
  const stored = read(COE_ACTIVE_STORAGE_KEY);
  if (stored === null || stored === undefined || stored === '') {
    write?.(COE_ACTIVE_STORAGE_KEY, 'true');
    return true;
  }
  return stored === 'true';
}

export function readCoeStartupBrainMode(read: StorageReader, write?: StorageWriter): 'inherit' | 'dedicated' {
  const stored = read(COE_BRAIN_MODE_STORAGE_KEY);
  if (stored === 'inherit') return 'inherit';
  if (stored === 'dedicated') return 'dedicated';
  write?.(COE_BRAIN_MODE_STORAGE_KEY, 'dedicated');
  return 'dedicated';
}

export function readCoeStartupBrainId(read: StorageReader, write?: StorageWriter): string {
  const stored = read(COE_BRAIN_ID_STORAGE_KEY);
  if (stored) return stored;
  write?.(COE_BRAIN_ID_STORAGE_KEY, COE_STARTUP_RECEPTION_BRAIN_ID);
  return COE_STARTUP_RECEPTION_BRAIN_ID;
}

export function readCoeStartupQuietMode(read: StorageReader): boolean {
  return read(COE_STARTUP_QUIET_MODE_KEY) === 'true'
    || read(DUGBEE_QUIET_STORAGE_KEY) === 'true'
    || read(DUGBEE_LEGACY_MUTE_STORAGE_KEY) === 'true';
}

export function buildCoeStartupContextFromStorage(read: StorageReader): CoeStartupWelcomeContext {
  const activeProjects = [
    ...safeParseList(read(COE_STARTUP_ACTIVE_PROJECTS_KEY)),
    read('project_active_name') ?? '',
    read('project_memory_active_project') ?? '',
  ];
  const unfinishedDocs = [
    ...safeParseList(read(COE_STARTUP_UNFINISHED_DOCS_KEY)),
    read('doc_creator_recent_document') ?? '',
    read('doc_creator_draft_name') ?? '',
  ];
  const configured = [
    ...safeParseList(read(COE_STARTUP_CONFIGURED_CAPABILITIES_KEY)),
    read('bee_talk_to_label') ? `${read('bee_talk_to_label')} ready` : '',
  ];
  return {
    userName: read('more_ai_user_name') ?? read('more_ai_profile_name') ?? read('more_ai_display_name') ?? '',
    hasSeenWelcome: read(COE_STARTUP_SEEN_KEY) === 'true',
    quietMode: readCoeStartupQuietMode(read),
    activeProjectNames: activeProjects,
    unfinishedDocumentNames: unfinishedDocs,
    configuredCapabilities: configured,
    unconfiguredCapabilities: safeParseList(read(COE_STARTUP_UNCONFIGURED_CAPABILITIES_KEY)),
    hardwareSummary: read(COE_STARTUP_HARDWARE_SUMMARY_KEY) ?? '',
    recentTaskLabel: read(COE_STARTUP_RECENT_TASK_KEY) ?? read('coe_recent_task_label') ?? read('coe_last_task_label') ?? '',
  };
}

export function buildCoeStartupWelcomeModel(context: CoeStartupWelcomeContext = {}): CoeStartupWelcomeModel {
  const activeProjectNames = uniqueClean(context.activeProjectNames, 3);
  const unfinishedDocumentNames = uniqueClean(context.unfinishedDocumentNames, 3);
  const configuredCapabilities = uniqueClean(context.configuredCapabilities, 4);
  const unconfiguredCapabilities = uniqueClean(context.unconfiguredCapabilities, 3);
  const recentTaskLabel = uniqueClean([context.recentTaskLabel], 1)[0] ?? '';
  const userName = uniqueClean([context.userName], 1)[0] ?? '';
  const hasReturningContext = Boolean(
    context.hasSeenWelcome ||
    activeProjectNames.length ||
    unfinishedDocumentNames.length ||
    configuredCapabilities.length ||
    recentTaskLabel,
  );
  const firstTime = !hasReturningContext;
  const choices = [...FIRST_TIME_CHOICES];
  if (!firstTime && recentTaskLabel) {
    choices.unshift({
      id: 'continue_last_task',
      label: `Continue ${recentTaskLabel}`,
      description: 'Pick up the last known task from the previous session.',
    });
  }

  const base: Omit<CoeStartupWelcomeModel, 'title' | 'body' | 'summary' | 'speechText' | 'firstTime' | 'shouldShow' | 'choices'> = {
    responseTargetMs: COE_STARTUP_RESPONSE_TARGET_MS,
    receptionBrain: {
      brainId: COE_STARTUP_RECEPTION_BRAIN_ID,
      label: COE_STARTUP_RECEPTION_BRAIN_LABEL,
      defaultMode: 'dedicated',
    },
    safety: {
      actsWithoutExplicitIntent: false,
      writesDuringWelcome: false,
      callsProvidersDuringWelcome: false,
      mentionsCredentials: false,
    },
  };

  if (context.quietMode) {
    return {
      ...base,
      shouldShow: false,
      firstTime,
      title: '',
      body: [],
      summary: [],
      choices,
      speechText: '',
    };
  }

  if (firstTime) {
    const hardwareLine = uniqueClean([context.hardwareSummary], 1)[0]
      ?? 'I am checking this computer\'s AI setup now so I can keep my promises realistic.';
    const body = [
      "I'm DugBee.",
      hardwareLine,
      'I can help you set up AI providers, build projects, create documents, generate images, make music, write code, or answer questions about anything you see on screen.',
      'What would you like to do today?',
    ];
    return {
      ...base,
      shouldShow: true,
      firstTime: true,
      title: 'Welcome to More AI.',
      body,
      summary: [],
      choices,
      speechText: redactStartupWelcomeText(`Welcome to More AI. ${body.join(' ')}`),
    };
  }

  const opener = RETURNING_OPENERS[Math.abs(context.phraseSeed ?? Date.now()) % RETURNING_OPENERS.length];
  const title = userName ? `${opener}, ${userName}.` : `${opener}.`;
  const summary = [
    ...activeProjectNames.map(name => `Active project: ${name}`),
    ...unfinishedDocumentNames.map(name => `Unfinished document or session: ${name}`),
    ...configuredCapabilities.map(name => `${name}`),
    ...unconfiguredCapabilities.map(name => `${name} not set up yet`),
  ].slice(0, 6);
  const body = [
    summary.length ? 'Here is what I can see from your saved workspace context:' : 'I am ready to help from wherever you want to start.',
    'What would you like to work on?',
  ];
  return {
    ...base,
    shouldShow: true,
    firstTime: false,
    title,
    body,
    summary,
    choices,
    speechText: redactStartupWelcomeText(`${title} ${summary.slice(0, 4).join('. ')}. What would you like to work on?`),
  };
}

export function choiceToStartupAction(
  choiceId: CoeStartupWelcomeChoiceId,
  model?: CoeStartupWelcomeModel | null,
): CoeStartupChoiceAction {
  if (choiceId === 'play_battleship') {
    return {
      choiceId,
      action: 'play_battleship',
      notice: 'Opening Battleship quick play. The computer can play instantly; DugBee commentary stays optional and respects quiet mode.',
      speechText: 'Let us play Battleship. The computer will handle shots instantly, and I can be the voice on the radio if you want commentary.',
    };
  }
  if (choiceId === 'compare_ai_models') {
    return {
      choiceId,
      action: 'compare_ai_models',
      notice: 'Opening model comparison. DugBee will compare only the models this computer can realistically use.',
      speechText: 'I will show what model comparison is available on this computer without pretending you have more AI horsepower than you do.',
      commandText: 'Compare AI models for this computer',
    };
  }
  if (choiceId === 'guided_tour') {
    return {
      choiceId,
      action: 'guided_tour',
      notice: 'DugBee is ready to give a quick tour. Ask about any tab, button, or workspace.',
      speechText: 'Absolutely. I can give you a quick tour. Start anywhere, and ask what a tab or button does.',
    };
  }
  if (choiceId === 'build_something') {
    return {
      choiceId,
      action: 'focus_prompt',
      notice: 'Tell DugBee what you are trying to create, and COE will route you to the right workspace.',
      speechText: 'Great. Tell me what you are trying to create, and I will help you get there.',
      commandText: 'I want to create ',
    };
  }
  if (choiceId === 'set_up_ai') {
    return {
      choiceId,
      action: 'guided_onboarding',
      notice: 'Starting guided AI setup. Settings stays the safe place for keys and provider configuration.',
      speechText: 'I can help set up AI providers and models. I will guide you, and keys only go into approved Settings fields.',
      submitText: 'I want to set up AI providers and models',
    };
  }
  if (choiceId === 'continue_last_task') {
    const recent = model?.choices.find(choice => choice.id === 'continue_last_task')?.label.replace(/^Continue\s+/i, '') ?? '';
    return {
      choiceId,
      action: 'continue_last_task',
      notice: recent ? `Ready to continue ${recent}.` : 'Ready to continue your last task.',
      speechText: recent ? `Ready to continue ${recent}. Tell me what changed, or say continue.` : 'Ready to continue your last task.',
      commandText: recent ? `Continue ${recent}` : 'Continue my last task',
    };
  }
  return {
    choiceId,
    action: 'dismiss',
    notice: 'Welcome dismissed. COE is still active in the command bar.',
    speechText: 'No problem. I will stay out of the way, and you can ask me anytime.',
  };
}

export function canStartupReceptionDeskAnswer(text: string): boolean {
  const clean = text.trim().toLowerCase();
  if (!clean) return false;
  return /\b(?:take me to|go to|open|where is|what does|what is this|what can i do here|help|manual|set up ai|provider setup|create a document|image generation|music|voice|video editor|picture editor|play battleship|battle ship|play a game|compare models|compare ai|what can my computer run|what is my hardware good for)\b/.test(clean);
}

export function requiresStartupSpecialistEscalation(text: string): boolean {
  const clean = text.trim().toLowerCase();
  if (!clean) return false;
  return /\b(?:debug|compile error|architecture|review this code|build a saas|multi-step|business plan|analyze|refactor|write code|generate a full|complex|orchestrate)\b/.test(clean);
}
