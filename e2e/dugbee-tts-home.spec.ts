import { expect, Page, test } from '@playwright/test';
import { navigateByEvent, setupApp } from './helpers';

type TtsTelemetry = {
  speakTexts: string[];
  events: Array<{ name: string; status?: string; engineLabel?: string }>;
  webSpeechTexts: string[];
};

function installConsoleGate(page: Page) {
  const blocked: string[] = [];
  page.on('console', msg => {
    const text = msg.text();
    const isBlockedError = msg.type() === 'error';
    const isUnhandled = /UnhandledPromiseRejection|unhandledrejection|runtime exception|Tauri invoke error|missing handler/i.test(text);
    if (isBlockedError || isUnhandled) {
      const loc = msg.location();
      const source = loc.url ? ` @ ${loc.url}:${loc.lineNumber}:${loc.columnNumber}` : '';
      blocked.push(`${msg.type()}: ${text}${source}`);
    }
  });
  page.on('pageerror', error => blocked.push(`pageerror: ${error.message}`));
  return blocked;
}

async function installTtsTelemetry(page: Page) {
  await page.addInitScript(() => {
    const w = window as Window & {
      __MORE_AI_TTS_E2E__?: TtsTelemetry;
      fetch: typeof fetch;
    };
    w.__MORE_AI_TTS_E2E__ = { speakTexts: [], events: [], webSpeechTexts: [] };
    const originalFetch = window.fetch.bind(window);
    window.fetch = async (...args: Parameters<typeof fetch>) => {
      const input = args[0];
      const init = args[1];
      const url = typeof input === 'string'
        ? input
        : input instanceof Request
          ? input.url
          : String(input);
      if (url.includes('127.0.0.1:7874/speak')) {
        let text = '';
        const body = init?.body;
        if (typeof body === 'string') {
          try { text = String(JSON.parse(body).text ?? ''); } catch { text = body; }
        }
        w.__MORE_AI_TTS_E2E__?.speakTexts.push(text);
      }
      return originalFetch(...args);
    };
    for (const name of ['dugbee:tts-warming', 'dugbee:tts-ready', 'dugbee:tts-fallback']) {
      window.addEventListener(name, event => {
        const detail = (event as CustomEvent<{ status?: string; engineLabel?: string }>).detail ?? {};
        w.__MORE_AI_TTS_E2E__?.events.push({ name, status: detail.status, engineLabel: detail.engineLabel });
      });
    }
  });
}

async function setupDugBeeTtsPage(page: Page, options: { audioSeconds?: number } = {}) {
  await installTtsTelemetry(page);
  await setupApp(page, {
    beeTtsAudioDurationSeconds: options.audioSeconds ?? 0.25,
  });
  await expect.poll(
    () => page.getByTestId('talk-to-selector').getAttribute('data-dugbee-tts-status'),
    { timeout: 10000 },
  ).toBe('ready');
  await page.evaluate(() => {
    const w = window as Window & { __MORE_AI_TTS_E2E__?: TtsTelemetry };
    if (w.__MORE_AI_TTS_E2E__) {
      w.__MORE_AI_TTS_E2E__.speakTexts = [];
      w.__MORE_AI_TTS_E2E__.webSpeechTexts = [];
    }
  });
}

async function telemetry(page: Page): Promise<TtsTelemetry> {
  return page.evaluate(() => {
    const w = window as Window & { __MORE_AI_TTS_E2E__?: TtsTelemetry };
    return w.__MORE_AI_TTS_E2E__ ?? { speakTexts: [], events: [], webSpeechTexts: [] };
  });
}

async function dispatchCoeSpeech(page: Page, text: string) {
  await page.evaluate((phrase) => {
    window.dispatchEvent(new CustomEvent('coe:speak-text', {
      detail: { text: phrase, displayText: phrase, mode: 'normal' },
    }));
  }, text);
}

async function expectSpeakingCycle(page: Page) {
  await expect(page.locator('.bee-avatar-wrap')).toHaveClass(/bee-state--speaking/, { timeout: 5000 });
  await expect(page.locator('.bee-avatar-wrap')).not.toHaveClass(/bee-state--speaking/, { timeout: 10000 });
}

async function submitCoeWithSpeakReplies(page: Page, text: string, speakReplies: boolean) {
  const toggle = page.getByTestId('coe-speak-replies-toggle');
  if (speakReplies) {
    if (!(await toggle.isChecked())) await toggle.check();
  } else if (await toggle.isChecked()) {
    await toggle.uncheck();
  }
  await page.getByTestId('coe-command-input').fill(text);
  await page.getByTestId('coe-command-send').click();
}

test.describe('DugBee TTS and Home Screen release verification', () => {
  test('startup readiness and diagnostics expose active DugBee TTS engine', async ({ page }) => {
    const blocked = installConsoleGate(page);
    await setupDugBeeTtsPage(page);

    const talkTo = page.getByTestId('talk-to-selector');
    await expect(talkTo).toHaveAttribute('data-dugbee-tts-status', 'ready');
    await expect(talkTo).toContainText(/DugBee Local TTS/i);

    await page.getByTestId('bee-tts-diagnostics-button').click();
    await expect(page.locator('.bee-diag-panel')).toBeVisible();
    await expect(page.locator('.bee-diag-panel')).toContainText(/Voice Diagnostics/i);
    await expect(page.locator('.bee-diag-panel')).toContainText(/Mock Bee TTS/i);
    await expect(page.getByTestId('bee-tts-selected-port')).toContainText('7874');
    await expect(page.getByTestId('bee-tts-storage-root')).toContainText(/bee/i);
    await expect(page.getByTestId('bee-tts-storage-probe')).toContainText(/writable/i);

    expect(blocked.filter(line => !line.includes('127.0.0.1:7874/speak'))).toEqual([]);
  });

  test('COE speak replies toggle gates DugBee TTS playback', async ({ page }) => {
    const blocked = installConsoleGate(page);
    await setupDugBeeTtsPage(page);

    await submitCoeWithSpeakReplies(page, 'what can I do here?', false);
    await page.waitForTimeout(500);
    expect((await telemetry(page)).speakTexts).toEqual([]);

    await submitCoeWithSpeakReplies(page, 'what can I do here?', true);
    await expect.poll(async () => (await telemetry(page)).speakTexts.length, { timeout: 5000 }).toBeGreaterThan(0);
    await expectSpeakingCycle(page);
    expect((await telemetry(page)).speakTexts.join('\n')).toContain('Chat');

    expect(blocked).toEqual([]);
  });

  test('long and pronunciation sample speech reaches the TTS pipeline without stuck speaking state', async ({ page }) => {
    const blocked = installConsoleGate(page);
    await setupDugBeeTtsPage(page);

    const longSpeech = [
      'Hello Doug, I am DugBee.',
      'This longer verification paragraph checks VMware vSphere, ESXi host, PowerShell, Active Directory, OpenRouter, BitNet, Ollama, More AI, and DugBee is ready.',
      'The final sentinel phrase is release voice verification complete.',
    ].join(' ');
    await dispatchCoeSpeech(page, longSpeech);
    await expectSpeakingCycle(page);

    const sent = (await telemetry(page)).speakTexts.join('\n');
    for (const phrase of ['Hello Doug', 'VMware vSphere', 'ESXi host', 'PowerShell', 'OpenRouter', 'BitNet', 'Ollama', 'More AI', 'DugBee is ready']) {
      expect(sent).toContain(phrase);
    }
    expect(sent).toContain('release voice verification complete');

    expect(blocked).toEqual([]);
  });

  test('serial COE speech requests preserve order and avoid duplicate playback', async ({ page }) => {
    const blocked = installConsoleGate(page);
    await setupDugBeeTtsPage(page, { audioSeconds: 0.15 });

    const samples = ['Queue sample alpha.', 'Queue sample beta.', 'Queue sample gamma.'];
    for (const sample of samples) {
      const expectedCount = (await telemetry(page)).speakTexts.length + 1;
      await dispatchCoeSpeech(page, sample);
      await expect.poll(async () => (await telemetry(page)).speakTexts.length, { timeout: 5000 }).toBe(expectedCount);
      await expect(page.locator('.bee-avatar-wrap')).not.toHaveClass(/bee-state--speaking/, { timeout: 10000 });
    }

    const sent = (await telemetry(page)).speakTexts.filter(Boolean);
    expect(sent).toEqual(samples);
    expect(new Set(sent).size).toBe(sent.length);
    expect(blocked).toEqual([]);
  });

  test('rapid COE speech requests interrupt safely with latest request winning', async ({ page }) => {
    const blocked = installConsoleGate(page);
    await setupDugBeeTtsPage(page, { audioSeconds: 0.8 });

    const samples = ['Rapid speech alpha.', 'Rapid speech beta.', 'Rapid speech gamma.'];
    await page.evaluate((phrases) => {
      for (const phrase of phrases) {
        window.dispatchEvent(new CustomEvent('coe:speak-text', {
          detail: { text: phrase, displayText: phrase, mode: 'normal' },
        }));
      }
    }, samples);

    await expect.poll(async () => (await telemetry(page)).speakTexts.some(text => text.includes('Rapid speech gamma')), { timeout: 5000 }).toBe(true);
    await expect(page.getByTestId('dugbee-response')).toContainText('Rapid speech gamma');
    await expect(page.locator('.bee-avatar-wrap')).not.toHaveClass(/bee-state--speaking/, { timeout: 10000 });
    const sent = (await telemetry(page)).speakTexts.filter(Boolean);
    expect(new Set(sent).size).toBe(sent.length);
    expect(blocked).toEqual([]);
  });

  test('stop speaking and route transitions do not leave DugBee stuck', async ({ page }) => {
    const blocked = installConsoleGate(page);
    await setupDugBeeTtsPage(page, { audioSeconds: 1.2 });

    await dispatchCoeSpeech(page, 'This long spoken response should stop cleanly when the COE stop button is pressed.');
    await expect(page.locator('.bee-avatar-wrap')).toHaveClass(/bee-state--speaking/, { timeout: 5000 });
    await page.getByTestId('coe-panic-stop').click();
    await expect(page.locator('.bee-avatar-wrap')).not.toHaveClass(/bee-state--speaking/, { timeout: 5000 });

    await dispatchCoeSpeech(page, 'This route transition speech should survive a surface change without crashing.');
    await expect(page.locator('.bee-avatar-wrap')).toHaveClass(/bee-state--speaking/, { timeout: 5000 });
    await navigateByEvent(page, 'settings');
    await expect(page.getByTestId('coe-context-chip')).toContainText(/Settings/i);
    await expect(page.locator('.bee-avatar-wrap')).not.toHaveClass(/bee-state--speaking/, { timeout: 10000 });

    expect(blocked).toEqual([]);
  });

  test('fallback labels Web Speech when local TTS playback fails', async ({ page }) => {
    const blocked = installConsoleGate(page);
    await setupDugBeeTtsPage(page);

    await page.evaluate(() => {
      const w = window as Window & { __MORE_AI_TTS_E2E__?: TtsTelemetry };
      const originalSpeak = window.speechSynthesis.speak.bind(window.speechSynthesis);
      window.speechSynthesis.speak = (utterance: SpeechSynthesisUtterance) => {
        w.__MORE_AI_TTS_E2E__?.webSpeechTexts.push(utterance.text);
        originalSpeak(utterance);
      };
    });
    await page.unroute('http://127.0.0.1:7874/speak');
    await page.route('http://127.0.0.1:7874/speak', route => route.fulfill({
      status: 503,
      contentType: 'application/json',
      body: JSON.stringify({ error: 'forced fallback from Playwright' }),
    }));

    await dispatchCoeSpeech(page, 'Fallback verification phrase.');
    await expect.poll(
      () => page.getByTestId('talk-to-selector').getAttribute('data-dugbee-tts-status'),
      { timeout: 5000 },
    ).toBe('fallback');
    await expect.poll(async () => (await telemetry(page)).webSpeechTexts.length, { timeout: 5000 }).toBeGreaterThan(0);
    await expect(page.locator('.bee-avatar-wrap')).not.toHaveClass(/bee-state--speaking/, { timeout: 10000 });

    expect(blocked.filter(line => !line.includes('127.0.0.1:7874/speak'))).toEqual([]);
  });

  test('Home Screen overlay stays above chrome and role cards route to expected surfaces', async ({ page }) => {
    const blocked = installConsoleGate(page);
    await setupDugBeeTtsPage(page);

    const cases = [
      { role: 'Marketing', tab: 'growth' },
      { role: 'Research', tab: 'knowledge' },
      { role: 'Business', tab: 'metrics' },
      { role: 'Product', tab: 'doccreator' },
      { role: 'Programming', tab: 'ide' },
      { role: 'Engineering', tab: 'orchestra' },
      { role: 'Creator', tab: 'music' },
      { role: 'Everything', tab: 'chat' },
    ] as const;

    for (const item of cases) {
      await page.getByRole('button', { name: /Home Screen/i }).click();
      const overlay = page.locator('.goal-screen-overlay');
      await expect(overlay).toBeVisible();
      await expect(overlay).toHaveCSS('position', 'fixed');
      await expect.poll(async () => Number(await overlay.evaluate(el => getComputedStyle(el).zIndex))).toBeGreaterThan(1_000_000);
      await expect.poll(() => page.evaluate(() => {
        const center = document.elementFromPoint(window.innerWidth / 2, window.innerHeight / 2);
        return Boolean(center?.closest('.goal-screen'));
      })).toBe(true);

      await page.locator('.goal-tile', { hasText: item.role }).click();
      await expect(overlay).toBeHidden({ timeout: 5000 });
      await expect.poll(() => page.evaluate(() => localStorage.getItem('app_active_tab')), { timeout: 5000 }).toBe(item.tab);
      await expect.poll(() => page.evaluate(() => localStorage.getItem('more_ai_role')), { timeout: 5000 }).not.toBeNull();
      if (item.role === 'Creator') {
        const visibleSubTabs = page.locator('.app-nav-tabs');
        for (const label of ['Music', 'Voice', 'Video Editor', 'Picture Editor', 'Grow Content', 'Doc Creator', 'Doc Extractor']) {
          await expect(visibleSubTabs).toContainText(label);
        }
      }
    }

    expect(blocked).toEqual([]);
  });
});
