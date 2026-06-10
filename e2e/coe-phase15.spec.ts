import { expect, Page, test } from '@playwright/test';
import { navigateByEvent, setupApp } from './helpers';

function installConsoleCleanGate(page: Page) {
  const blocked: string[] = [];
  page.on('console', msg => {
    const text = msg.text();
    const isBlockedError = msg.type() === 'error';
    const isReactHookWarning = msg.type() === 'warning' && /React Hook|final argument passed to useEffect|changed size between renders/i.test(text);
    const isUnhandled = /UnhandledPromiseRejection|unhandledrejection|runtime exception/i.test(text);
    if (isBlockedError || isReactHookWarning || isUnhandled) {
      const loc = msg.location();
      const source = loc.url ? ` @ ${loc.url}:${loc.lineNumber}:${loc.columnNumber}` : '';
      blocked.push(`${msg.type()}: ${text}${source}`);
    }
  });
  page.on('pageerror', error => blocked.push(`pageerror: ${error.message}`));
  return blocked;
}

async function setupPhase15(page: Page) {
  await setupApp(page);
  const welcomeDismiss = page.getByLabel('Dismiss DugBee welcome');
  if (await welcomeDismiss.isVisible({ timeout: 500 }).catch(() => false)) {
    await welcomeDismiss.click();
  }
  await expect(page.getByTestId('coe-command-bar')).toBeVisible();
  await expect(page.getByTestId('coe-command-input')).toBeEnabled();
}

async function submitCoe(page: Page, text: string, mode: 'ask' | 'guide' | 'draft' | 'do' | 'play' = 'ask') {
  await page.getByTestId('coe-mode-selector').selectOption(mode);
  const speak = page.getByTestId('coe-speak-replies-toggle');
  if (await speak.isChecked()) await speak.uncheck();
  await page.getByTestId('coe-command-input').fill(text);
  await page.getByTestId('coe-command-send').click();
}

test.describe('COE Phase 15 test plan coverage', () => {
  test('console-clean gate stays quiet while loading and navigating core COE surfaces', async ({ page }) => {
    const blocked = installConsoleCleanGate(page);
    await setupPhase15(page);

    for (const tab of ['chat', 'ide', 'music', 'webview', 'p2p', 'settings', 'manual'] as const) {
      await navigateByEvent(page, tab);
      await expect(page.getByTestId('coe-command-bar')).toBeVisible();
      await expect(page.getByTestId('coe-command-input')).toBeEnabled();
    }

    await page.waitForTimeout(250);
    expect(blocked).toEqual([]);
  });

  test('global COE command bar is reachable across Chat, IDE, Music, WebView, Collaborate, Settings, and Manual', async ({ page }) => {
    await setupPhase15(page);

    const surfaces = [
      { tab: 'chat', label: /Chat/i },
      { tab: 'ide', label: /IDE|Write Code/i },
      { tab: 'music', label: /Music/i },
      { tab: 'webview', label: /AI WebView/i },
      { tab: 'p2p', label: /Collaborate|P2P/i },
      { tab: 'settings', label: /Settings/i },
      { tab: 'manual', label: /Manual/i },
    ] as const;

    for (const surface of surfaces) {
      await navigateByEvent(page, surface.tab);
      await expect(page.getByTestId('coe-command-bar')).toHaveClass(/coe-command-bar--active/);
      await expect(page.getByTestId('coe-command-input')).toBeEnabled();
      await expect(page.getByTestId('coe-context-chip')).toContainText(surface.label);
    }
  });

  test('typed COE command works without microphone or spoken reply', async ({ page }) => {
    await setupPhase15(page);
    await navigateByEvent(page, 'chat');

    await submitCoe(page, 'what can I do here?', 'guide');

    await expect(page.getByTestId('coe-command-notice')).toContainText(/Sent to COE in Guide mode/i);
    await expect(page.locator('.bee-response-text')).toContainText(/On Chat|Model selector|Prompt input/i, { timeout: 5000 });
  });

  test('IDE COE handoff prepares an audit-safe agent prompt without enabling writes or terminal commands', async ({ page }) => {
    await setupPhase15(page);
    await navigateByEvent(page, 'ide');
    await expect(page.getByTestId('ide-workspace')).toBeVisible();

    await page.evaluate(() => {
      window.dispatchEvent(new CustomEvent('coe:capability-handoff', {
        detail: {
          path: 'delegate',
          primarySurfaceId: 'ide',
          taskType: 'project_audit',
          originalUserIntent: 'Run a discovery-only audit of the current project.',
          capabilityName: 'COE IDE Agent',
        },
      }));
    });

    await expect(page.locator('.ide-prompt-textarea')).toHaveValue(/discovery-only audit|Run audit/i);
    await expect(page.locator('.ide-agent-perms')).toBeVisible();
    await expect(page.locator('label', { hasText: 'Write files' }).locator('input')).not.toBeChecked();
    await expect(page.locator('label', { hasText: 'Run commands' }).locator('input')).not.toBeChecked();
  });

  test('Music lyric/style drafting stages replacements for confirmation instead of overwriting user text', async ({ page }) => {
    await setupPhase15(page);
    await navigateByEvent(page, 'music');

    const styles = page.locator('.ms-styles-textarea').first();
    await styles.fill('existing warm synth style');
    await page.locator('.ms-chat-input').fill('Suggest styles for a chill synthwave track');
    await page.locator('.ms-chat-send').click();

    await expect(page.locator('.ms-chat-ai-text').last()).toContainText(/Mock lyric|Verse/i, { timeout: 5000 });
    await page.getByRole('button', { name: /Copy to Styles/i }).last().click();

    await expect(page.getByTestId('music-coe-banner')).toContainText(/needs confirmation|Confirm before replacing/i);
    await expect(styles).toHaveValue('existing warm synth style');
  });

  test('WebView COE inspect and action controls require explicit permission', async ({ page }) => {
    await setupPhase15(page);
    await navigateByEvent(page, 'webview');

    await expect(page.getByTestId('webview-coe-dock')).toBeVisible();
    const summarize = page.getByRole('button', { name: /Summarize Visible Page/i });
    await expect(summarize).toBeDisabled();

    await page.getByRole('button', { name: /Approve Inspect/i }).click();
    await expect(summarize).toBeEnabled();
    await summarize.click();
    await expect(page.getByTestId('webview-coe-output')).toContainText(/Summary state|Example/i);

    await page.getByRole('button', { name: /Approve Action/i }).click();
    await expect(page.locator('.ai-webview-coe-state', { hasText: /Action: approved/i })).toBeVisible();
  });

  test('guided provider setup handles chat request, redacts pasted keys, and keeps the user in safe setup flow', async ({ page }) => {
    await setupPhase15(page);
    await navigateByEvent(page, 'chat');

    await submitCoe(page, 'I want to set up OpenAI API models', 'ask');
    await expect(page.locator('.bee-response-text')).toContainText(/OpenAI|provider|Settings|key/i, { timeout: 5000 });
    await expect.poll(() => page.evaluate(() => sessionStorage.getItem('coe_pending_onboarding_intent'))).not.toBeNull();

    const fakeKey = `sk-proj-${'a'.repeat(48)}`;
    await submitCoe(page, fakeKey, 'ask');
    await expect(page.locator('.bee-response-text')).toContainText(/not take API keys|Settings|secure/i, { timeout: 5000 });
    await expect(page.locator('.bee-response-text')).not.toContainText(fakeKey);
  });

  test('stop/cancel behavior exposes safe checkpoint controls for running IDE agents', async ({ page }) => {
    await setupPhase15(page);
    await navigateByEvent(page, 'ide');
    await expect(page.getByTestId('ide-workspace')).toBeVisible();

    await page.locator('.ide-mode-btn', { hasText: 'Agent' }).click();
    await page.locator('.ide-prompt-textarea').fill('[phase15 hold] audit the current project and wait');
    await page.getByRole('button', { name: /Run Agent/i }).click();

    await expect(page.getByTestId('ide-agent-interrupt')).toBeVisible({ timeout: 5000 });
    await page.getByTestId('ide-agent-interrupt').click();
    await expect(page.getByTestId('ide-agent-interrupt-banner')).toContainText(/Stop requested|Stopped/i);
  });
});
