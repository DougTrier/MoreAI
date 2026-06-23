import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { goToAgentsHubCard, setupApp } from './helpers';

const CRITICAL_TEXT = /Trier OS\s*[-\u2014]\s*Critical UI Fault|ReferenceError:|ERR_CONNECTION_REFUSED|Failed to fetch dynamically imported module|localhost refused to connect/i;
const CRITICAL_CONSOLE = /Critical UI Fault|ReferenceError|ERR_CONNECTION_REFUSED|Failed to fetch dynamically imported module|Uncaught \(in promise\)|Cannot read properties of undefined/i;
const DANGEROUS_CLICK_TEXT = /delete|remove|clear|reset|stop|start|run|send|save|export|download|install|generate|approve|revoke|launch|open folder|buy|sponsor|github|coffee|record|go live|hard stop|turn coe/i;

interface ControlRecord {
  surface: string;
  index: number;
  tag: string;
  role: string | null;
  label: string;
  id: string;
  testId: string | null;
  disabled: boolean;
  visible: boolean;
  hitTarget: boolean;
  scrollableAncestorCanReveal: boolean;
  rect: { x: number; y: number; width: number; height: number };
}

interface SurfaceRecord {
  surface: string;
  visibleControls: number;
  skippedClickLikeControls: number;
  unlabeledControls: string[];
  overflowX: number;
  screenshot: string;
}

const controlReport: SurfaceRecord[] = [];
const consoleFailures: string[] = [];
const interactionFailures: string[] = [];

function safeName(name: string) {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 80) || 'surface';
}

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function normalizeTopCategoryLabel(value: string) {
  return value.replace(/[▴▾▲▼⌃⌄]/g, '').replace(/\s+/g, ' ').trim();
}

async function setupTraversal(page: Page) {
  page.on('console', (msg) => {
    if (msg.type() === 'error' && CRITICAL_CONSOLE.test(msg.text())) {
      consoleFailures.push(msg.text());
    }
  });
  page.on('pageerror', (err) => {
    if (CRITICAL_CONSOLE.test(err.message)) {
      consoleFailures.push(err.message);
    }
  });
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.addInitScript(() => {
    (window as any).__MORE_AI_E2E_IDE_AUDIT__ = true;
    (window as any).__MORE_AI_E2E_STRICT_NO_MONEY__ = true;
    localStorage.setItem('ide_mode', 'manual');
    localStorage.setItem('ide_agent_submode', 'agent');
    localStorage.setItem('ide_center_view', 'editor');
    localStorage.setItem('ide_model_band_collapsed', 'false');
    localStorage.setItem('ide_first_run_complete', 'true');
    localStorage.setItem('ide_first_agent_complete', 'true');
    localStorage.setItem('ide_workspace_path', 'G:\\More AI by Trier OS');
    localStorage.setItem('ide_local_model_ids', JSON.stringify([]));
    localStorage.setItem('ide_online_model_ids', JSON.stringify(['deepseek-v4-flash-openrouter-free']));
    localStorage.setItem('chat_local_model_ids', JSON.stringify(['test-2']));
    localStorage.setItem('chat_online_model_ids', JSON.stringify([]));
  });
  await setupApp(page, { waitForWorkspace: false });
  await expect(page.locator('.workspace-loading')).toBeHidden({ timeout: 60000 });
}

async function collectControls(page: Page, surface: string): Promise<ControlRecord[]> {
  return page.evaluate((surfaceName) => {
    const elements = Array.from(document.querySelectorAll('button, [role="button"], input, textarea, select'));
    return elements.map((element, index) => {
      const el = element as HTMLElement;
      const rect = el.getBoundingClientRect();
      const style = window.getComputedStyle(el);
      const label =
        (el.getAttribute('aria-label') || '').trim() ||
        (el.getAttribute('title') || '').trim() ||
        ((el as HTMLInputElement).placeholder || '').trim() ||
        (el.textContent || '').replace(/\s+/g, ' ').trim() ||
        (el.getAttribute('data-testid') || '').trim() ||
        el.id.trim();
      const disabled =
        (el as HTMLButtonElement | HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement).disabled ||
        el.getAttribute('aria-disabled') === 'true';
      const visible =
        rect.width > 0 &&
        rect.height > 0 &&
        rect.x + rect.width >= 0 &&
        rect.y + rect.height >= 0 &&
        rect.x <= window.innerWidth &&
        rect.y <= window.innerHeight &&
        style.display !== 'none' &&
        style.visibility !== 'hidden' &&
        Number(style.opacity || '1') > 0;
      const centerX = rect.x + rect.width / 2;
      const centerY = rect.y + rect.height / 2;
      const top = visible ? document.elementFromPoint(centerX, centerY) : null;
      const topControl = top?.closest?.('button, [role="button"], input, textarea, select') ?? null;
      const hitTarget = topControl === el || el.contains(top);
      let scrollableAncestorCanReveal = false;
      let ancestor = el.parentElement;
      while (ancestor) {
        const ancestorStyle = window.getComputedStyle(ancestor);
        const ancestorRect = ancestor.getBoundingClientRect();
        const canScrollY =
          /(auto|scroll|overlay)/.test(ancestorStyle.overflowY) &&
          ancestor.scrollHeight > ancestor.clientHeight + 1;
        const canScrollX =
          /(auto|scroll|overlay)/.test(ancestorStyle.overflowX) &&
          ancestor.scrollWidth > ancestor.clientWidth + 1;
        const verticallyClipped =
          rect.top < ancestorRect.top - 1 ||
          rect.bottom > ancestorRect.bottom + 1 ||
          rect.top < -1 ||
          rect.bottom > window.innerHeight + 1;
        const horizontallyClipped =
          rect.left < ancestorRect.left - 1 ||
          rect.right > ancestorRect.right + 1 ||
          rect.left < -1 ||
          rect.right > window.innerWidth + 1;
        if ((canScrollY && verticallyClipped) || (canScrollX && horizontallyClipped)) {
          scrollableAncestorCanReveal = true;
          break;
        }
        ancestor = ancestor.parentElement;
      }
      return {
        surface: surfaceName,
        index,
        tag: el.tagName.toLowerCase(),
        role: el.getAttribute('role'),
        label,
        id: el.id,
        testId: el.getAttribute('data-testid'),
        disabled,
        visible,
        hitTarget,
        scrollableAncestorCanReveal,
        rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
      };
    });
  }, surface);
}

async function hoverAndFocusRepresentativeControls(page: Page, surface: string, controls: ControlRecord[]) {
  const seen = new Set<string>();
  const representativeIndexes: number[] = [];
  for (const control of controls) {
    const key = `${control.tag}:${control.role || ''}:${control.label || control.id || control.testId || control.index}`;
    if (seen.has(key)) continue;
    seen.add(key);
    representativeIndexes.push(control.index);
  }

  const count = await page.locator('button, [role="button"], input, textarea, select').count();
  for (const i of representativeIndexes) {
    if (i >= count) continue;
    const locator = page.locator('button, [role="button"], input, textarea, select').nth(i);
    if (!(await locator.isVisible().catch(() => false))) continue;
    await locator.scrollIntoViewIfNeeded().catch((err) => {
      interactionFailures.push(`${surface}: control ${i} scroll failed: ${String(err)}`);
    });
    await locator.hover({ trial: true }).catch((err) => {
      interactionFailures.push(`${surface}: control ${i} hover failed: ${String(err)}`);
    });
    await locator.focus().catch((err) => {
      interactionFailures.push(`${surface}: control ${i} focus failed: ${String(err)}`);
    });
  }
}

async function assertSurfaceHealthy(page: Page, surface: string, testInfo: TestInfo) {
  await expect(page.locator('body')).not.toContainText(CRITICAL_TEXT, { timeout: 5000 });
  const bodyText = (await page.locator('body').innerText({ timeout: 5000 })).trim();
  expect(bodyText.length, `${surface} should not be blank`).toBeGreaterThan(20);

  const layout = await page.evaluate(() => ({
    innerWidth: window.innerWidth,
    scrollWidth: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth),
    activeText: (document.querySelector('.app-nav-tab--active')?.textContent || '').trim(),
  }));
  const overflowX = Math.max(0, layout.scrollWidth - layout.innerWidth);
  expect(overflowX, `${surface} horizontal overflow`).toBeLessThanOrEqual(96);

  const visibleControls = (await collectControls(page, surface)).filter((control) => control.visible);
  expect(visibleControls.length, `${surface} should expose interactive controls`).toBeGreaterThan(0);

  const unlabeledControls = visibleControls
    .filter((control) => (control.tag === 'button' || control.role === 'button') && !control.label)
    .map((control) => `${control.tag}#${control.index}`);
  const skippedClickLikeControls = visibleControls
    .filter((control) => DANGEROUS_CLICK_TEXT.test(control.label))
    .length;

  const outOfBoundsControls = visibleControls
    .filter((control) => control.hitTarget)
    .filter((control) => !control.scrollableAncestorCanReveal)
    .filter((control) =>
      control.rect.x < -1 ||
      control.rect.y < -1 ||
      control.rect.x + control.rect.width > 1921 ||
      control.rect.y + control.rect.height > 1081,
    )
    .map((control) => `${control.tag}#${control.index}:${control.label || control.id || control.testId || 'unlabeled'}`);
  expect(outOfBoundsControls, `${surface} visible controls should fit inside the viewport`).toEqual([]);

  await hoverAndFocusRepresentativeControls(page, surface, visibleControls.filter((control) => control.hitTarget));

  const screenshotName = `full-ui-${safeName(surface)}.png`;
  await page.screenshot({
    path: testInfo.outputPath(screenshotName),
    fullPage: false,
    animations: 'disabled',
    caret: 'hide',
  });

  controlReport.push({
    surface,
    visibleControls: visibleControls.length,
    skippedClickLikeControls,
    unlabeledControls,
    overflowX,
    screenshot: screenshotName,
  });
}

async function clickTopCategory(page: Page, label: string) {
  const normalized = normalizeTopCategoryLabel(label);
  await page
    .locator('.app-cat-pill')
    .filter({ hasText: new RegExp(`^\\s*${escapeRegExp(normalized)}`, 'i') })
    .first()
    .click();
  await page.waitForTimeout(250);
}

async function visibleTextList(page: Page, selector: string) {
  return page.locator(selector).evaluateAll((elements) =>
    elements
      .map((element) => (element.textContent || '').replace(/\s+/g, ' ').trim())
      .filter(Boolean),
  );
}

test.describe.configure({ mode: 'serial' });

test('full application renderer traversal and control qualification', async ({ page }, testInfo) => {
  await setupTraversal(page);
  await test.step('startup chat', async () => {
    await assertSurfaceHealthy(page, 'startup-chat', testInfo);
  });

  await test.step('about dialog', async () => {
    await page.locator('#btn-about').click();
    await expect(page.locator('.modal-backdrop, [role="dialog"]').first()).toBeVisible({ timeout: 5000 });
    await assertSurfaceHealthy(page, 'about-dialog', testInfo);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(250);
  });

  await test.step('manual', async () => {
    await page.locator('#btn-manual').click();
    await expect(page.locator('.manual-workspace')).toBeVisible({ timeout: 10000 });
    await assertSurfaceHealthy(page, 'manual', testInfo);
  });

  const categoryLabels = [...new Set((await visibleTextList(page, '.app-cat-pill')).map(normalizeTopCategoryLabel))];
  expect(categoryLabels.length, 'top-level categories should be discoverable').toBeGreaterThan(3);

  for (const category of categoryLabels) {
    await test.step(`category ${category}`, async () => {
      await clickTopCategory(page, category);
      await assertSurfaceHealthy(page, `category-${category}`, testInfo);
    });

    const tabLabels = [...new Set(await visibleTextList(page, '.app-nav-tab'))];
    for (const tab of tabLabels) {
      await test.step(`tab ${category} / ${tab}`, async () => {
        await page.locator('.app-nav-tab', { hasText: tab }).first().click();
        await page.waitForTimeout(250);
        await assertSurfaceHealthy(page, `${category}-${tab}`, testInfo);
      });
    }
  }

  await test.step('ide center tabs', async () => {
    await clickTopCategory(page, 'Build');
    await page.locator('.app-nav-tab', { hasText: 'Write Code' }).first().click();
    await expect(page.getByTestId('ide-workspace')).toBeVisible({ timeout: 30000 });
    for (const tab of ['Editor', 'Agent', 'Tools', 'Plugins']) {
      await page.locator('.ide-center-view-tab', { hasText: tab }).first().click();
      await page.waitForTimeout(250);
      await assertSurfaceHealthy(page, `ide-${tab}`, testInfo);
    }
  });

  await test.step('platform hub cards', async () => {
    for (const card of ['Connect AI', 'Browse Models', 'Bridge Agent', 'MCP Servers', 'Ext. Apps', 'Usage & Cost']) {
      await goToAgentsHubCard(page, card);
      await page.waitForTimeout(250);
      await assertSurfaceHealthy(page, `platform-card-${card}`, testInfo);
    }
  });

  await testInfo.attach('full-ui-traversal-control-report.json', {
    body: JSON.stringify({ surfaces: controlReport, consoleFailures, interactionFailures }, null, 2),
    contentType: 'application/json',
  });

  expect(consoleFailures, 'critical console/page errors').toEqual([]);
  expect(interactionFailures, 'control hover/focus failures').toEqual([]);
  const unlabeled = controlReport.flatMap((surface) =>
    surface.unlabeledControls.map((control) => `${surface.surface}: ${control}`),
  );
  expect(unlabeled, 'visible button-like controls should have a label, title, aria-label, id, or data-testid').toEqual([]);
});
