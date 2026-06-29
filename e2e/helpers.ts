import { expect, Page } from '@playwright/test';
import { mockTauriIPC } from './mock-tauri';

type FirstRunE2EProfile =
  | 'no-model'
  | 'existing-ollama'
  | 'existing-lmstudio-gguf'
  | 'existing-hf-gguf'
  | 'no-gpu'
  | 'offline'
  | 'skipped-starter'
  | 'returning-user';

interface SetupAppOptions {
  firstRunProfile?: FirstRunE2EProfile;
  forceOffline?: boolean;
  waitForWorkspace?: boolean;
  initialTab?: TabId;
  expectStartupShellWithinMs?: number;
  appShellTimeoutMs?: number;
  beeTtsReadyAfterMs?: number;
  beeTtsAudioDurationSeconds?: number;
  showStartupWelcome?: boolean;
  navigationWaitUntil?: 'load' | 'domcontentloaded' | 'networkidle' | 'commit';
  ideLocalModelIds?: string[];
  ideOnlineModelIds?: string[];
  ideMode?: 'manual' | 'conductor';
  ideAgentSubMode?: 'chat' | 'agent';
  ideConductorModelId?: string | null;
}

type TabId =
  | 'chat' | 'ide' | 'ai' | 'music' | 'voice' | 'metrics' | 'settings' | 'manual'
  | 'emailrep' | 'docextractor' | 'briefing' | 'adversary' | 'playbooks' | 'agent'
  | 'p2p' | 'journal' | 'skills' | 'orchestra' | 'swarm' | 'execution' | 'scheduler'
  | 'multiapp' | 'folderwatchers' | 'growth' | 'knowledge' | 'translation' | 'apps'
  | 'bridge' | 'mcp' | 'openrouter' | 'colosseum' | 'webview' | 'catalog'
  | 'doccreator' | 'piceditor' | 'editor';

const AGENTS_HUB_CARDS = new Map<string, string>([
  ['connect ai', 'Connect AI'],
  ['ai', 'Connect AI'],
  ['browse models', 'Browse Models'],
  ['openrouter', 'Browse Models'],
  ['bridge agent', 'Bridge Agent'],
  ['mcp servers', 'MCP Servers'],
  ['ext. apps', 'Ext. Apps'],
  ['external apps', 'Ext. Apps'],
  ['usage', 'Usage & Cost'],
  ['usage & cost', 'Usage & Cost'],
  ['metrics', 'Usage & Cost'],
]);

const LEGACY_DEEP_TABS = new Map<string, TabId>([
  ['p2p discover', 'p2p'],
  ['collaborate', 'p2p'],
  ['journal', 'journal'],
  ['briefing', 'briefing'],
  ["today's brief", 'briefing'],
  ['knowledge base', 'knowledge'],
  ['knowledge', 'knowledge'],
  ['translate', 'translation'],
  ['translation', 'translation'],
  ['run intel', 'execution'],
  ['run intelligence', 'execution'],
  ['unified agent', 'agent'],
  ['red team', 'adversary'],
  ['adversary', 'adversary'],
  ['ai colosseum', 'colosseum'],
  ['ai web', 'webview'],
  ['ai webview', 'webview'],
]);

function makeSilentWavBuffer(durationSeconds = 0.08, sampleRate = 8000): Buffer {
  const samples = Math.max(1, Math.floor(durationSeconds * sampleRate));
  const dataSize = samples * 2;
  const buffer = Buffer.alloc(44 + dataSize);
  buffer.write('RIFF', 0);
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write('WAVE', 8);
  buffer.write('fmt ', 12);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36);
  buffer.writeUInt32LE(dataSize, 40);
  return buffer;
}

export async function setupApp(page: Page, options: SetupAppOptions = {}) {
  page.on('pageerror', err => console.error('PAGE ERROR:', err.message));
  const silentWav = makeSilentWavBuffer(options.beeTtsAudioDurationSeconds ?? 0.08);
  let beeTtsFirstProbeAt: number | null = null;
  const beeTtsReadyAfterMs = Math.max(0, options.beeTtsReadyAfterMs ?? 0);
  const isBeeTtsReady = () => {
    if (beeTtsReadyAfterMs <= 0) return true;
    if (beeTtsFirstProbeAt === null) beeTtsFirstProbeAt = Date.now();
    return Date.now() - beeTtsFirstProbeAt >= beeTtsReadyAfterMs;
  };
  await page.route('http://127.0.0.1:7874/diagnostics**', async route => {
    if (!isBeeTtsReady()) {
      await route.fulfill({
        status: 503,
        contentType: 'application/json',
        body: JSON.stringify({
          server: 'starting',
          last_error: 'Mock Bee TTS is still warming',
          last_fallback_reason: 'delayed sidecar fixture',
        }),
      });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        server: 'online',
        engine: 'mock',
        engine_label: 'Mock Bee TTS',
        preferred_engine: 'Mock Bee TTS',
        last_engine_used: 'Mock Bee TTS',
        total_speak_calls: 1,
        edge_success_count: 1,
        piper_success_count: 0,
        web_fallback_count: 0,
        edge_tts_available: true,
        edge_voice: 'Mock Neural Voice',
        piper_ready: true,
        script_source: 'source_checkout',
        script_path: 'G:\\More AI by Trier OS\\bee_server.py',
        python_path: 'G:\\More AI by Trier OS\\src-tauri\\resources\\python_env\\python.exe',
        log_dir: 'C:\\Users\\Doug\\AppData\\Roaming\\com.trieross.more-ai\\logs',
        tts_storage_root: 'C:\\Users\\Doug\\.more_ai\\bee',
        tts_storage_probe: { ok: true, detail: 'Bee TTS storage is writable.', likely_cause: null },
        piper_binary_path: 'C:\\Users\\Doug\\.more_ai\\bee\\piper.exe',
        piper_binary_ready: true,
        piper_active_voice_downloaded: true,
        piper_active_voice_model_path: 'C:\\Users\\Doug\\.more_ai\\bee\\voices\\en_US-lessac-medium.onnx',
        piper_active_voice_config_path: 'C:\\Users\\Doug\\.more_ai\\bee\\voices\\en_US-lessac-medium.onnx.json',
        piper_repair_status: 'ready',
        piper_repair_message: 'Piper offline fallback assets are present.',
        last_error: null,
        latency_ms: 12,
      }),
    });
  });
  await page.route('http://127.0.0.1:7874/speak', async route => {
    if (!isBeeTtsReady()) {
      await route.fulfill({
        status: 503,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'Mock Bee TTS is still warming' }),
      });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: 'audio/wav',
      headers: {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Expose-Headers': 'X-More-AI-TTS-Engine',
        'X-More-AI-TTS-Engine': 'Mock Bee TTS',
      },
      body: silentWav,
    });
  });
  await page.addInitScript(mockTauriIPC);
  await page.addInitScript(({
    firstRunProfile,
    forceOffline,
    initialTab,
    showStartupWelcome,
    ideLocalModelIds,
    ideOnlineModelIds,
    ideMode,
    ideAgentSubMode,
    ideConductorModelId,
  }) => {
    if (firstRunProfile) {
      (window as any).__MORE_AI_E2E_FIRST_RUN_PROFILE__ = firstRunProfile;
    }
    if (forceOffline) {
      Object.defineProperty(navigator, 'onLine', {
        value: false,
        configurable: true,
      });
    }
    Object.defineProperty(navigator, 'mediaDevices', {
      value: {
        getUserMedia: async () => ({ getTracks: () => [{ stop() {} }] }),
        enumerateDevices: async () => [],
      },
      configurable: true,
    });
    class InstantUtterance {
      text: string;
      rate = 1;
      pitch = 1;
      volume = 1;
      onstart: (() => void) | null = null;
      onend: (() => void) | null = null;
      onerror: (() => void) | null = null;
      constructor(text: string) { this.text = text; }
    }
    Object.defineProperty(window, 'SpeechSynthesisUtterance', {
      value: InstantUtterance,
      configurable: true,
    });
    Object.defineProperty(window, 'speechSynthesis', {
      value: {
        cancel() {},
        speak(utterance: InstantUtterance) {
          setTimeout(() => {
            utterance.onstart?.();
            utterance.onend?.();
          }, 0);
        },
      },
      configurable: true,
    });
    localStorage.setItem('more_ai_role', 'everything');
    localStorage.setItem('more_ai_goal_screen_dismissed', 'true');
    localStorage.setItem('ide_first_run_complete', 'true');
    localStorage.setItem('ide_first_agent_complete', 'true');
    localStorage.setItem('ide_workspace_path', 'G:\\More AI by Trier OS');
    const ideLocalIds = Array.isArray(ideLocalModelIds) ? ideLocalModelIds : ['test-2'];
    const ideOnlineIds = Array.isArray(ideOnlineModelIds) ? ideOnlineModelIds : [];
    if (firstRunProfile) {
      localStorage.removeItem('ide_local_model_ids');
      localStorage.removeItem('ide_online_model_ids');
    } else {
      localStorage.setItem('ide_local_model_ids', JSON.stringify(ideLocalIds));
      localStorage.setItem('ide_online_model_ids', JSON.stringify(ideOnlineIds));
    }
    localStorage.setItem('ide_mode', ideMode ?? 'manual');
    localStorage.setItem('ide_agent_submode', ideAgentSubMode ?? 'chat');
    if (ideConductorModelId === null) localStorage.removeItem('ide_conductor_model_id');
    else if (ideConductorModelId) localStorage.setItem('ide_conductor_model_id', ideConductorModelId);
    localStorage.setItem('coe_active', 'true');
    localStorage.setItem('coe_speak_replies', 'false');
    if (showStartupWelcome) {
      localStorage.removeItem('coe_startup_welcome_quiet');
      localStorage.removeItem('dugbee_quiet_until_wake');
      localStorage.removeItem('bee_muted');
      localStorage.removeItem('coe_startup_welcome_seen');
      sessionStorage.removeItem('coe_startup_welcome_dismissed_session');
    } else {
      localStorage.setItem('coe_startup_welcome_quiet', 'true');
      localStorage.setItem('coe_startup_welcome_seen', 'true');
      sessionStorage.setItem('coe_startup_welcome_dismissed_session', 'e2e');
    }
    if (firstRunProfile) {
      localStorage.removeItem('chat_local_model_ids');
      localStorage.removeItem('chat_online_model_ids');
    } else {
      localStorage.setItem('chat_local_model_ids', JSON.stringify(['test-2']));
      localStorage.setItem('chat_online_model_ids', JSON.stringify([]));
    }
    localStorage.removeItem('chat_peer_model_id');
    if (initialTab) {
      localStorage.setItem('app_active_tab', initialTab);
    } else {
      localStorage.removeItem('app_active_tab');
    }
    localStorage.removeItem('app_expanded_cat');
  }, {
    firstRunProfile: options.firstRunProfile ?? null,
    forceOffline: options.forceOffline ?? false,
    initialTab: options.initialTab ?? null,
    showStartupWelcome: options.showStartupWelcome ?? false,
    ideLocalModelIds: options.ideLocalModelIds ?? null,
    ideOnlineModelIds: options.ideOnlineModelIds ?? null,
    ideMode: options.ideMode ?? null,
    ideAgentSubMode: options.ideAgentSubMode ?? null,
    ideConductorModelId: options.ideConductorModelId,
  });
  // The app is a Vite-powered SPA; document lifecycle events can lag or stall
  // while large lazy chunks/assets finish compiling. The setup contract is:
  // shell visible, primary navigation available, and no workspace still hidden
  // behind the fallback. That mirrors when a human can safely start changing tabs.
  await page.goto('/', { waitUntil: options.navigationWaitUntil ?? 'commit' });
  if (options.expectStartupShellWithinMs) {
    await expect.poll(async () => {
      const staticSplashVisible = await page.getByTestId('static-startup-splash').isVisible().catch(() => false);
      const progressShellVisible = await page.getByTestId('first-run-progress-shell').isVisible().catch(() => false);
      const appShellVisible = await page.locator('.app-shell').isVisible().catch(() => false);
      return staticSplashVisible || progressShellVisible || appShellVisible;
    }, {
      message: 'startup must show either the static splash, React progress shell, or app shell',
      timeout: options.expectStartupShellWithinMs,
    }).toBe(true);
  }
  const appShellTimeoutMs = options.appShellTimeoutMs ?? 90000;
  await expect(page.locator('.app-shell')).toBeVisible({ timeout: appShellTimeoutMs });
  await expect(page.locator('#btn-manual')).toBeVisible({ timeout: appShellTimeoutMs });
  if (options.waitForWorkspace !== false) {
    await expect(page.locator('.workspace-loading')).toBeHidden({ timeout: 20000 });
  }
}

export async function navigateByEvent(page: Page, tab: TabId) {
  await page.evaluate((tabId) => {
    window.dispatchEvent(new CustomEvent('navigate:tab', { detail: tabId }));
  }, tab);
  await page.waitForTimeout(150);
}

export async function goToAgentsHubCard(page: Page, cardLabel: string) {
  const platform = page.locator('.app-cat-pill', { hasText: 'Platform' }).first();
  await platform.click();
  const agentsTab = page.locator('.app-nav-tab', { hasText: 'Agents LLM/API' }).first();
  await agentsTab.click();
  await expect(page.locator('.agents-hub')).toBeVisible({ timeout: 5000 });
  await page.locator('.agents-hub-card', { hasText: cardLabel }).first().click();
}

export async function goToTab(page: Page, catLabel: string, tabLabel: string) {
  const normalizedTab = tabLabel.trim().toLowerCase();

  if (catLabel.trim().toLowerCase() === 'grow') {
    if (normalizedTab === 'email reputation') {
      await goToTab(page, 'Platform', 'Email Reputation');
      return;
    }
    if (normalizedTab === 'grow content') {
      await goToTab(page, 'Create', 'Grow Content');
      return;
    }
    const deepTab = LEGACY_DEEP_TABS.get(normalizedTab);
    if (deepTab) {
      await navigateByEvent(page, deepTab);
      return;
    }
  }

  const hubCard = AGENTS_HUB_CARDS.get(normalizedTab);
  if (catLabel.trim().toLowerCase() === 'platform' && hubCard) {
    await goToAgentsHubCard(page, hubCard);
    return;
  }

  const deepTab = LEGACY_DEEP_TABS.get(normalizedTab);
  if (deepTab && catLabel.trim().toLowerCase() !== 'create') {
    await navigateByEvent(page, deepTab);
    return;
  }

  const catPill = page.locator('.app-cat-pill', { hasText: catLabel }).first();
  await catPill.click();
  const tab = page.locator('.app-nav-tab', { hasText: tabLabel }).first();
  await expect(tab).toBeVisible({ timeout: 5000 });
  await tab.click();
}
