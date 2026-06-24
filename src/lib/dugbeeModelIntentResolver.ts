import { normalizeDugBeeText, stripDugBeeAddressFromText } from './dugbeeWake';

export type DugBeeModelTaskType =
  | 'chat'
  | 'coding'
  | 'agent_tools'
  | 'documents'
  | 'research'
  | 'writing'
  | 'image'
  | 'audio'
  | 'video'
  | 'business'
  | 'general';

export interface DugBeeModelIntentRequirements {
  isModelSelectionRequest: boolean;
  wantsRecommendation: boolean;
  taskTypes: DugBeeModelTaskType[];
  localPreference: 'required' | 'preferred' | 'acceptable' | 'unspecified';
  onlinePreference: 'required' | 'preferred' | 'acceptable' | 'unspecified';
  privacyPreference: 'private' | 'balanced' | 'unspecified';
  budgetPreference: 'free_or_low_cost' | 'balanced' | 'unspecified';
  toolUse: 'required' | 'preferred' | 'not_needed' | 'unspecified';
  documentUse: 'required' | 'possible' | 'not_needed' | 'unspecified';
  codingMode: 'chat_code' | 'ide_agent' | 'either' | 'unspecified';
  modalities: string[];
  runtimeAvailability: 'offline_required' | 'online_ok' | 'unspecified';
  normalizedText: string;
  confidence: number;
  reasons: string[];
}

const PROVIDER_ALIAS_REPLACEMENTS: Array<[RegExp, string]> = [
  [/\b(?:queen|quinn|q win|queue win|cue win|kwen)\b/g, 'qwen'],
  [/\b(?:oh llama|o llama|oh lama|o lama|olama|ollama)\b/g, 'ollama'],
  [/\b(?:cloud|clawed|claud|clod)\b/g, 'claude'],
  [/\b(?:deep seek|deep seat|deep sick|deep six)\b/g, 'deepseek'],
  [/\b(?:hugging face|huggin face|hug and face)\b/g, 'huggingface'],
  [/\b(?:l m studio|lm studio|elm studio|lmstudio)\b/g, 'lmstudio'],
  [/\b(?:open router|open route|openrouter)\b/g, 'openrouter'],
  [/\b(?:chat gpt|chat gp t|g p t)\b/g, 'gpt'],
];

function normalizeModelIntentText(text: string): string {
  let normalized = normalizeDugBeeText(stripDugBeeAddressFromText(text));
  for (const [pattern, replacement] of PROVIDER_ALIAS_REPLACEMENTS) {
    normalized = normalized.replace(pattern, replacement);
  }
  return normalized.replace(/\s+/g, ' ').trim();
}

function addTask(tasks: Set<DugBeeModelTaskType>, task: DugBeeModelTaskType, reasons: string[], reason: string) {
  tasks.add(task);
  reasons.push(reason);
}

export function resolveDugBeeModelIntentRequirements(input: string): DugBeeModelIntentRequirements {
  const normalizedText = normalizeModelIntentText(input);
  const reasons: string[] = [];
  const taskTypes = new Set<DugBeeModelTaskType>();
  const modalities = new Set<string>();

  const asksRecommendation = /\b(?:best|recommend|recommendation|which|what|should i use|should i download|can i run|pick|choose|need|good for)\b/.test(normalizedText);
  const namesModelSurface = /\b(?:ai|agent|llm|model|ollama|qwen|llama|mistral|deepseek|claude|gemini|openrouter|huggingface|lmstudio)\b/.test(normalizedText);

  if (/\b(?:coding ai|code|coding|program|developer|ide|refactor|debug)\b/.test(normalizedText)) {
    addTask(taskTypes, normalizedText.includes('agent') || normalizedText.includes('ide') ? 'agent_tools' : 'coding', reasons, 'coding request');
    modalities.add('code');
  }
  if (/\b(?:tool|agent|use tools|edit files|run commands|automation)\b/.test(normalizedText)) {
    addTask(taskTypes, 'agent_tools', reasons, 'tool-use request');
  }
  if (/\b(?:document|pdf|excel|spreadsheet|word|file|summarize)\b/.test(normalizedText)) {
    addTask(taskTypes, 'documents', reasons, 'document request');
    modalities.add('document');
  }
  if (/\b(?:research|search|study|citations|sources)\b/.test(normalizedText)) {
    addTask(taskTypes, 'research', reasons, 'research request');
  }
  if (/\b(?:write|writing|email|report|letter|summary)\b/.test(normalizedText)) {
    addTask(taskTypes, 'writing', reasons, 'writing request');
  }
  if (/\b(?:image|picture|photo|draw|generate art)\b/.test(normalizedText)) {
    addTask(taskTypes, 'image', reasons, 'image request');
    modalities.add('image');
  }
  if (/\b(?:voice|audio|music|song|tts|speech)\b/.test(normalizedText)) {
    addTask(taskTypes, normalizedText.includes('music') || normalizedText.includes('song') ? 'audio' : 'chat', reasons, 'audio or voice request');
    modalities.add('audio');
  }
  if (/\b(?:video|movie|clip)\b/.test(normalizedText)) {
    addTask(taskTypes, 'video', reasons, 'video request');
    modalities.add('video');
  }
  if (/\b(?:business|work|office|excel|customer|sales)\b/.test(normalizedText)) {
    addTask(taskTypes, 'business', reasons, 'business/work request');
  }
  if (/\b(?:smart one|free one|good one|general ai|make my computer smarter|best ai|best llm|best model|best brain|best assistant)\b/.test(normalizedText)) {
    addTask(taskTypes, 'general', reasons, 'general model-selection request');
  }

  if (taskTypes.size === 0 && asksRecommendation && namesModelSurface) {
    addTask(taskTypes, 'general', reasons, 'model recommendation request');
  }

  const offlineRequested = /\b(?:offline|without internet|local only|on my computer|on this computer)\b/.test(normalizedText);
  const localRequested = offlineRequested || /\b(?:local|ollama|lmstudio|llama.cpp|bitnet)\b/.test(normalizedText);
  const onlineRequested = /\b(?:online|cloud|api|openrouter|claude|gemini|chatgpt|gpt)\b/.test(normalizedText);
  const freeRequested = /\b(?:free|cheap|low cost|no token|no subscription)\b/.test(normalizedText);
  const privateRequested = /\b(?:private|privacy|local only|offline|sensitive)\b/.test(normalizedText);
  const toolRequired = /\b(?:agent|tool|tools|edit files|run commands|ide agent|automation)\b/.test(normalizedText);
  const documentRequired = /\b(?:document|pdf|excel|spreadsheet|word)\b/.test(normalizedText);

  const isModelSelectionRequest = (asksRecommendation && (namesModelSurface || taskTypes.size > 0))
    || /\b(?:smart one|free one|good one|coding ai|works without internet|help with excel|something for work|best brain|best assistant)\b/.test(normalizedText);

  return {
    isModelSelectionRequest,
    wantsRecommendation: asksRecommendation || isModelSelectionRequest,
    taskTypes: Array.from(taskTypes),
    localPreference: localRequested ? (offlineRequested ? 'required' : 'preferred') : onlineRequested ? 'acceptable' : 'unspecified',
    onlinePreference: onlineRequested ? 'preferred' : localRequested ? 'acceptable' : 'unspecified',
    privacyPreference: privateRequested ? 'private' : 'unspecified',
    budgetPreference: freeRequested ? 'free_or_low_cost' : 'unspecified',
    toolUse: toolRequired ? 'required' : taskTypes.has('agent_tools') ? 'preferred' : 'unspecified',
    documentUse: documentRequired ? 'required' : taskTypes.has('documents') ? 'possible' : 'unspecified',
    codingMode: normalizedText.includes('ide') || normalizedText.includes('agent')
      ? 'ide_agent'
      : taskTypes.has('coding')
        ? 'chat_code'
        : 'unspecified',
    modalities: Array.from(modalities),
    runtimeAvailability: offlineRequested ? 'offline_required' : onlineRequested ? 'online_ok' : 'unspecified',
    normalizedText,
    confidence: isModelSelectionRequest ? Math.min(0.95, 0.45 + (reasons.length * 0.1)) : 0.2,
    reasons,
  };
}
