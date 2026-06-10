import { test, expect } from '@playwright/test';
import { navigateByEvent, setupApp } from './helpers';
import { UI_MAP } from '../src/lib/uiMap';

const VISIBLE_NAV_SURFACES = [
  { tabId: 'chat', nav: 'Chat', standalone: true },
  { tabId: 'ide', cat: 'Build', nav: 'Write Code' },
  { tabId: 'skills', cat: 'Build', nav: 'Build a Skill' },
  { tabId: 'orchestra', cat: 'Build', nav: 'Orchestra' },
  { tabId: 'swarm', cat: 'Build', nav: 'Swarm Mode' },
  { tabId: 'scheduler', cat: 'Build', nav: 'Scheduler' },
  { tabId: 'multiapp', cat: 'Build', nav: 'Multi-App' },
  { tabId: 'folderwatchers', cat: 'Build', nav: 'Folder Watchers' },
  { tabId: 'playbooks', cat: 'Build', nav: 'Playbooks' },
  { tabId: 'colosseum', nav: 'AI Colosseum', standalone: true },
  { tabId: 'webview', nav: 'AI WebView', standalone: true },
  { tabId: 'p2p', nav: 'Collaborate', standalone: true },
  { tabId: 'music', cat: 'Create', nav: 'Music' },
  { tabId: 'voice', cat: 'Create', nav: 'Voice' },
  { tabId: 'editor', cat: 'Create', nav: 'Video Editor' },
  { tabId: 'piceditor', cat: 'Create', nav: 'Picture Editor' },
  { tabId: 'growth', cat: 'Create', nav: 'Grow Content' },
  { tabId: 'doccreator', cat: 'Create', nav: 'Doc Creator' },
  { tabId: 'docextractor', cat: 'Create', nav: 'Doc Extractor' },
  { tabId: 'agents', cat: 'Platform', nav: 'Agents LLM/API' },
  { tabId: 'catalog', cat: 'Platform', nav: 'Catalog' },
  { tabId: 'settings', cat: 'Platform', nav: 'Settings' },
  { tabId: 'emailrep', cat: 'Platform', nav: 'Email Reputation' },
  { tabId: 'manual', cat: 'Platform', nav: 'Manual' },
] as const;

async function submitBee(page: import('@playwright/test').Page, text: string) {
  await page.getByLabel('Ask Bee Bot').fill(text);
  await page.getByLabel('Send message to Bee').click();
}

async function ensureCoeOn(page: import('@playwright/test').Page) {
  const toggle = page.getByTestId('coe-toggle');
  if ((await page.evaluate(() => localStorage.getItem('coe_active'))) !== 'true') {
    await toggle.click();
  }
  await expect.poll(() => page.evaluate(() => localStorage.getItem('coe_active'))).toBe('true');
}

async function ensureCoeOff(page: import('@playwright/test').Page) {
  const toggle = page.getByTestId('coe-toggle');
  if ((await page.evaluate(() => localStorage.getItem('coe_active'))) === 'true') {
    await toggle.click();
  } else {
    await page.evaluate(() => localStorage.setItem('coe_active', 'false'));
  }
  await expect.poll(() => page.evaluate(() => localStorage.getItem('coe_active'))).toBe('false');
}

test.describe('COE human-facing app awareness', () => {
  test.beforeEach(async ({ page }) => {
    await page.route('http://127.0.0.1:**/speak', route => route.fulfill({ status: 503, body: '' }));
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'mediaDevices', {
        value: {
          getUserMedia: () => Promise.reject(new Error('microphone disabled for COE no-mic test')),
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
    });
    await setupApp(page);
  });

  test('answers what screen the user is looking at without backend names', async ({ page }) => {
    await navigateByEvent(page, 'p2p');

    await submitBee(page, 'DugBee, what am I looking at?');

    const response = page.locator('.bee-response-text');
    await expect(response).toContainText(/Collaborate/i, { timeout: 5000 });
    await expect(response).toContainText(/P2P Session/i);
    await expect(response).not.toContainText(/tab id|activeTab|component|backend/i);
  });

  test('explains what the user can do on the current surface', async ({ page }) => {
    await navigateByEvent(page, 'music');

    await submitBee(page, 'what can I do here?');

    const response = page.locator('.bee-response-text');
    await expect(response).toContainText(/Music/i, { timeout: 5000 });
    await expect(response).toContainText(/Prompt input|Generate button/i);
  });

  test('finds a human-facing control by visible label or common phrase', async ({ page }) => {
    await navigateByEvent(page, 'p2p');

    await submitBee(page, 'where is agent chat?');

    const response = page.locator('.bee-response-text');
    await expect(response).toContainText(/Agent Chat panel|Agent Chat/i, { timeout: 5000 });
    await expect(response).toContainText(/Collaborate/i);
  });

  test('COE info modal explains voice, typing, DugBee channel, brain choice, and permission modes', async ({ page }) => {
    await page.getByLabel('Open COE info').click();

    const modal = page.getByTestId('coe-info-modal');
    await expect(modal).toBeVisible();
    await expect(modal).toContainText(/voice or typing/i);
    await expect(modal).toContainText(/DugBee's voice channel/i);
    await expect(modal).toContainText(/Talk To/i);
    await expect(modal).toContainText(/COE Brain/i);
    await expect(modal).toContainText(/Ask:/i);
    await expect(modal).toContainText(/Guide:/i);
    await expect(modal).toContainText(/Draft:/i);
    await expect(modal).toContainText(/Do:/i);
    await expect(modal).toContainText(/Play:/i);
  });

  test('COE toggle shows off/on state and current Talk To brain behavior', async ({ page }) => {
    const toggle = page.getByTestId('coe-toggle');
    if ((await page.evaluate(() => localStorage.getItem('coe_active'))) === 'true') {
      await toggle.click();
      await expect.poll(() => page.evaluate(() => localStorage.getItem('coe_active'))).toBe('false');
    }

    await expect(toggle).toHaveText(/COE/);
    await expect(toggle).toHaveAttribute('title', /COE OFF.*COE Brain is set to/i);

    await toggle.click();
    await expect.poll(() => page.evaluate(() => localStorage.getItem('coe_active'))).toBe('true');
    await expect(toggle).toHaveAttribute('title', /COE ON.*DugBee Voice is active/i);
  });

  test('COE command bar is inactive until COE is turned on from the bar', async ({ page }) => {
    await ensureCoeOff(page);

    await expect(page.getByTestId('coe-command-bar')).toHaveClass(/coe-command-bar--inactive/);
    await expect(page.getByTestId('coe-command-input')).toBeDisabled();
    await expect(page.getByTestId('coe-command-input')).toHaveAttribute('placeholder', /Turn COE On/i);

    await page.getByTestId('coe-command-bar').click();
    await expect(page.getByTestId('coe-command-notice')).toContainText(/COE is off/i);

    await page.getByTestId('coe-toggle').click();
    await expect.poll(() => page.evaluate(() => localStorage.getItem('coe_active'))).toBe('true');
    await expect(page.getByTestId('coe-command-input')).toBeEnabled();
    await expect(page.getByTestId('coe-command-input')).toHaveAttribute('placeholder', /Ask COE about this screen/i);
  });

  test('COE command bar supports focus shortcut, mode selection, multiline, and typed no-mic submit', async ({ page }) => {
    await ensureCoeOn(page);

    await page.keyboard.press('Control+Alt+C');
    await expect(page.getByTestId('coe-command-input')).toBeFocused();

    await page.getByTestId('coe-mode-selector').selectOption('guide');
    await expect(page.getByTestId('coe-mode-selector')).toHaveValue('guide');

    await page.getByTestId('coe-command-input').fill('what can I do here?');
    await page.keyboard.down('Shift');
    await page.keyboard.press('Enter');
    await page.keyboard.up('Shift');
    await page.getByTestId('coe-command-input').pressSequentially('please include controls');
    await expect(page.getByTestId('coe-command-input')).toHaveValue(/what can I do here\?\nplease include controls/);

    await page.keyboard.press('Enter');
    await expect(page.getByTestId('coe-command-input')).toHaveValue('');
    await expect(page.getByTestId('coe-command-notice')).toContainText(/Sent to COE in Guide mode/i);
    await expect(page.locator('.bee-response-text')).toContainText(/On Chat|Model selector|Prompt input/i, { timeout: 5000 });
  });

  test('COE command bar context chip updates and history button opens conversation history', async ({ page }) => {
    await ensureCoeOn(page);
    await navigateByEvent(page, 'p2p');

    await expect(page.getByTestId('coe-context-chip')).toContainText(/Collaborate \/ P2P Session/i);
    await page.getByLabel('Open COE conversation history').click();
    await expect(page.locator('.bee-history-drawer')).toBeVisible({ timeout: 5000 });
  });

  test('walks visible navigation surfaces and verifies COE map coverage', async ({ page }) => {
    for (const surface of VISIBLE_NAV_SURFACES) {
      const mapEntry = UI_MAP[surface.tabId];
      expect(mapEntry, `missing COE UI map entry for ${surface.tabId}`).toBeTruthy();
      expect(mapEntry.label, `${surface.tabId} needs a human-facing label`).toBeTruthy();
      expect(mapEntry.controls.length, `${surface.tabId} needs visible controls`).toBeGreaterThan(0);

      if (surface.standalone) {
        await page.locator('.app-cat-pill', { hasText: surface.nav }).first().click();
      } else {
        await page.locator('.app-cat-pill', { hasText: surface.cat }).first().click();
        const tab = page.locator('.app-nav-tab', { hasText: surface.nav }).first();
        await expect(tab, `${surface.nav} should be visible in ${surface.cat}`).toBeVisible({ timeout: 5000 });
        await tab.click();
      }

      await expect.poll(
        async () => page.evaluate(() => localStorage.getItem('app_active_tab')),
        { message: `${surface.nav} should become the active app tab` },
      ).toBe(surface.tabId);
    }
  });
});
