import { expect, Page } from '@playwright/test';
import { mockTauriIPC } from './mock-tauri';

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

export async function setupApp(page: Page) {
  page.on('pageerror', err => console.error('PAGE ERROR:', err.message));
  const silentWav = makeSilentWavBuffer();
  await page.route('http://127.0.0.1:7874/diagnostics**', async route => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        server: 'online',
        engine: 'mock',
        engine_label: 'Mock Bee TTS',
        last_error: null,
        latency_ms: 12,
      }),
    });
  });
  await page.route('http://127.0.0.1:7874/speak', async route => {
    await route.fulfill({
      status: 200,
      contentType: 'audio/wav',
      body: silentWav,
    });
  });
  await page.addInitScript(mockTauriIPC);
  await page.addInitScript(() => {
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
    localStorage.setItem('ide_local_model_ids', JSON.stringify(['test-2']));
    localStorage.setItem('ide_online_model_ids', JSON.stringify([]));
    localStorage.setItem('ide_mode', 'manual');
    localStorage.setItem('ide_agent_submode', 'chat');
    localStorage.setItem('coe_active', 'true');
    localStorage.setItem('coe_speak_replies', 'false');
    localStorage.setItem('coe_startup_welcome_quiet', 'true');
    localStorage.setItem('coe_startup_welcome_seen', 'true');
    sessionStorage.setItem('coe_startup_welcome_dismissed_session', 'e2e');
    localStorage.setItem('chat_local_model_ids', JSON.stringify(['test-2']));
    localStorage.setItem('chat_online_model_ids', JSON.stringify([]));
    localStorage.removeItem('chat_peer_model_id');
    localStorage.removeItem('app_active_tab');
    localStorage.removeItem('app_expanded_cat');
  });
  await page.goto('/');
  await expect(page.locator('.app-shell')).toBeVisible({ timeout: 10000 });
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
