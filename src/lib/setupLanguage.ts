// Copyright © 2026 Doug Trier / Trier OS. All Rights Reserved.

export type SetupFeature =
  | 'chat'
  | 'image'
  | 'voice'
  | 'video'
  | 'music'
  | 'external_app'
  | 'runtime'
  | 'model';

export interface PlainSetupAction {
  feature: SetupFeature;
  title: string;
  message: string;
  actionLabel: string;
  diagnostics: string;
  detailVisibleByDefault: false;
  severity: 'info' | 'warning' | 'error';
}

export interface RuntimeChoiceInput {
  feature: SetupFeature;
  selectedLabel?: string | null;
  localAvailable?: boolean;
  hostedAvailable?: boolean;
  hardwareNote?: string | null;
  reason?: string | null;
}

const TECHNICAL_NOISE = [
  /^traceback \(most recent call last\)/i,
  /\bsite-packages\b/i,
  /\bnode_modules\b/i,
  /\bstack backtrace\b/i,
  /\bpanicked at\b/i,
  /\blocalhost\b/i,
  /\b127\.0\.0\.1\b/i,
  /\bport\s+\d+\b/i,
  /\bECONNREFUSED\b/i,
  /\bTypeError\b/i,
  /\bSecurityError\b/i,
];

const FEATURE_LABELS: Record<SetupFeature, string> = {
  chat: 'Chat',
  image: 'Image generation',
  voice: 'Voice',
  video: 'Video generation',
  music: 'Music generation',
  external_app: 'External app bridge',
  runtime: 'Local AI setup',
  model: 'Model setup',
};

const FEATURE_ACTIONS: Record<SetupFeature, string> = {
  chat: 'Open Model Setup',
  image: 'Set Up Local Image Generation',
  voice: 'Repair Voice',
  video: 'Set Up Video Generation',
  music: 'Set Up Music Generation',
  external_app: 'Open External Apps',
  runtime: 'Open Setup',
  model: 'Open Model Setup',
};

export function hasTechnicalDetails(raw: unknown): boolean {
  const text = String(raw ?? '');
  return TECHNICAL_NOISE.some(pattern => pattern.test(text));
}

export function summarizeTechnicalFailure(raw: unknown): string {
  const text = String(raw ?? '').trim();
  if (!text) return 'No diagnostic detail was returned.';
  const firstUseful = text
    .split(/\r?\n/)
    .map(line => line.trim())
    .find(line => line && !TECHNICAL_NOISE.some(pattern => pattern.test(line)));
  return (firstUseful || text.split(/\r?\n/)[0] || text).slice(0, 260);
}

export function buildPlainSetupAction(
  raw: unknown,
  feature: SetupFeature,
  fallbackAction?: string,
): PlainSetupAction {
  const text = String(raw ?? '');
  const lower = text.toLowerCase();
  const label = FEATURE_LABELS[feature];
  const actionLabel = fallbackAction || FEATURE_ACTIONS[feature];

  let message = `${label} is not ready yet. Use ${actionLabel} and More AI will guide the setup.`;
  if (/api key|unauthorized|authentication|invalid key|401/.test(lower)) {
    message = `${label} could not use the selected API key. Check the key or choose another available provider.`;
  } else if (/rate limit|too many requests|quota|429/.test(lower)) {
    message = `${label} hit a provider rate limit. Wait a moment or choose another available model.`;
  } else if (/not found|unknown model|404/.test(lower)) {
    message = `${label} could not find that model. Choose a listed model or open Model Setup to download/register it.`;
  } else if (/connection refused|cannot reach|econnrefused|localhost|127\.0\.0\.1|port/.test(lower)) {
    message = `${label} could not reach the local helper it needs. Use ${actionLabel} so More AI can start or repair it.`;
  } else if (/traceback|site-packages|node_modules|stack backtrace|panicked at|typeerror|securityerror/.test(lower)) {
    message = `${label} hit a local setup problem. Use ${actionLabel} to repair it, or choose a hosted model if one is available.`;
  } else {
    const summary = summarizeTechnicalFailure(text);
    if (summary && !hasTechnicalDetails(summary)) {
      message = `${label} stopped: ${summary}`;
    }
  }

  return {
    feature,
    title: `${label} needs setup`,
    message,
    actionLabel,
    diagnostics: text,
    detailVisibleByDefault: false,
    severity: 'error',
  };
}

export function explainModelRuntimeChoice(input: RuntimeChoiceInput): string {
  const featureLabel = FEATURE_LABELS[input.feature];
  const selected = input.selectedLabel ? `${input.selectedLabel} ` : '';
  if (input.localAvailable) {
    return `${selected}will run locally for ${featureLabel.toLowerCase()} because More AI found a compatible local model and helper.`;
  }
  if (input.hostedAvailable) {
    return `${selected}will use a hosted model because local setup is not ready yet. This keeps the feature usable while More AI guides local setup.`;
  }
  const hardware = input.hardwareNote ? ` ${input.hardwareNote}` : '';
  const reason = input.reason ? ` ${input.reason}` : '';
  return `${featureLabel} needs one more setup step before it can run.${hardware}${reason}`;
}

export function setupGuidanceForFeature(feature: SetupFeature): string {
  return `${FEATURE_LABELS[feature]} will either work immediately, offer ${FEATURE_ACTIONS[feature]}, or stay out of the primary selector until it is usable.`;
}
