import { test, expect, Page, Locator } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { setupApp } from './helpers';

type Surface = {
  category: string;
  tab: string;
  key: string;
};

type Finding = {
  surface: string;
  label: string;
  detail: string;
  screenshot?: string;
};

type VerificationReport = {
  pass: string;
  viewport: string;
  surfaces: string[];
  routesPassed: string[];
  failedRoutes: Finding[];
  consoleErrors: string[];
  pageErrors: string[];
  unhandledRejections: string[];
  clippingFindings: Finding[];
  inaccessibleControls: Finding[];
  deadButtons: Finding[];
  stateLeaks: Finding[];
  placeholderLeaks: Finding[];
  modalDropdownIssues: Finding[];
  manualVerification: Finding[];
  screenshots: string[];
  totalButtonsSeen: number;
  totalInteractionsTested: number;
  safeClicksPerformed: number;
};

const VIEWPORT = { width: 1920, height: 1080 };
const OUT_DIR = path.join(process.cwd(), 'test-results', 'release-verification-1920x1080');
const SCREENSHOT_DIR = path.join(OUT_DIR, 'screenshots');
let currentAuditSurface = 'startup';

const destructiveOrExternalPattern =
  /\b(delete|remove|clear|reset|hard stop|stop local server|stop\b|start\b|send\b|save\b|new\b|add\b|download|install|repair|export|import|generate|record|go live|boot|apply|run\b|compile|optimize|pull|open folder|browse|print|copy|continue|sponsor|coffee|github|buy)\b/i;

const safeClickPattern =
  /\b(about|info|history|refresh|view|details|advanced|collapse|expand|close|cancel|back|proof|all|in progress|complete|archived|paused|yaml editor|execution plan|run history)\b/i;

function makeReport(pass: string): VerificationReport {
  return {
    pass,
    viewport: `${VIEWPORT.width}x${VIEWPORT.height}`,
    surfaces: [],
    routesPassed: [],
    failedRoutes: [],
    consoleErrors: [],
    pageErrors: [],
    unhandledRejections: [],
    clippingFindings: [],
    inaccessibleControls: [],
    deadButtons: [],
    stateLeaks: [],
    placeholderLeaks: [],
    modalDropdownIssues: [],
    manualVerification: [],
    screenshots: [],
    totalButtonsSeen: 0,
    totalInteractionsTested: 0,
    safeClicksPerformed: 0,
  };
}

function ensureOutputDirs() {
  fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
}

function slug(input: string): string {
  return input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 90) || 'surface';
}

function normalizeText(input: string | null | undefined): string {
  return String(input ?? '').replace(/\s+/g, ' ').trim();
}

function normalizeNavLabel(input: string | null | undefined): string {
  return normalizeText(input)
    .replace(/[\u25be\u25b4\u25b2\u25bc\u25b3\u25bd]/gi, '')
    .trim();
}

function escapeRegExp(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function labelMatcher(label: string): RegExp {
  return new RegExp(escapeRegExp(label).replace(/\s+/g, '\\s+'), 'i');
}

async function visibleLabel(locator: Locator): Promise<string> {
  const text = normalizeText(await locator.textContent().catch(() => ''));
  if (text) return text;
  const aria = normalizeText(await locator.getAttribute('aria-label').catch(() => ''));
  if (aria) return aria;
  const title = normalizeText(await locator.getAttribute('title').catch(() => ''));
  if (title) return title;
  const id = normalizeText(await locator.getAttribute('id').catch(() => ''));
  if (id) return `#${id}`;
  const cls = normalizeText(await locator.getAttribute('class').catch(() => ''));
  return cls ? `.${cls.split(/\s+/).slice(0, 3).join('.')}` : 'unlabelled control';
}

async function isInViewport(locator: Locator): Promise<boolean> {
  return locator.evaluate(el => {
    const rect = el.getBoundingClientRect();
    return rect.width > 0
      && rect.height > 0
      && rect.bottom > 0
      && rect.right > 0
      && rect.top < window.innerHeight
      && rect.left < window.innerWidth;
  }).catch(() => false);
}

async function settle(page: Page) {
  await page.waitForTimeout(220);
  await page.locator('.workspace-loading').waitFor({ state: 'hidden', timeout: 8000 }).catch(() => {});
}

async function capture(page: Page, report: VerificationReport, name: string): Promise<string> {
  const screenshotPath = path.join(SCREENSHOT_DIR, `${slug(`${report.pass}-${name}`)}.png`);
  try {
    await page.screenshot({ path: screenshotPath, fullPage: false, animations: 'disabled', caret: 'hide', timeout: 5000 });
    report.screenshots.push(screenshotPath);
    return screenshotPath;
  } catch (error) {
    const fallbackPath = screenshotPath.replace(/\.png$/, '.screenshot-error.txt');
    fs.writeFileSync(fallbackPath, `Screenshot failed: ${String(error)}`, 'utf8');
    report.screenshots.push(fallbackPath);
    return fallbackPath;
  }
}

async function setupReleasePage(page: Page, report: VerificationReport) {
  ensureOutputDirs();
  await page.setViewportSize(VIEWPORT);
  page.on('console', msg => {
    if (msg.type() === 'error') {
      const text = msg.text();
      if (!/favicon|ResizeObserver loop/i.test(text)) {
        const location = msg.location();
        const source = location.url ? ` (${location.url}:${location.lineNumber}:${location.columnNumber})` : '';
        report.consoleErrors.push(`[${currentAuditSurface}] ${text}${source}`);
      }
    }
  });
  page.on('pageerror', err => report.pageErrors.push(err.stack || err.message));
  await page.addInitScript(() => {
    (window as any).__MORE_AI_RELEASE_UNHANDLED__ = [];
    window.addEventListener('unhandledrejection', event => {
      (window as any).__MORE_AI_RELEASE_UNHANDLED__.push(String(event.reason?.message ?? event.reason ?? 'unhandled rejection'));
    });
  });
  await setupApp(page, { waitForWorkspace: true });
  await settle(page);
}

async function collectUnhandled(page: Page, report: VerificationReport) {
  const entries = await page.evaluate(() => (window as any).__MORE_AI_RELEASE_UNHANDLED__ ?? []).catch(() => []);
  for (const entry of entries) {
    if (!report.unhandledRejections.includes(entry)) report.unhandledRejections.push(entry);
  }
}

async function clickCategory(page: Page, category: string) {
  await page.locator('.app-cat-pill', { hasText: labelMatcher(normalizeNavLabel(category)) }).first().click();
  await settle(page);
}

async function clickSurface(page: Page, surface: Surface) {
  await clickCategory(page, surface.category);
  const tab = page.locator('.app-nav-tab', { hasText: labelMatcher(surface.tab) }).first();
  await expect(tab).toBeVisible({ timeout: 5000 });
  await tab.click();
  await settle(page);
}

async function discoverSurfaces(page: Page, report: VerificationReport): Promise<Surface[]> {
  const surfaces: Surface[] = [];
  const seen = new Set<string>();
  const categoryButtons = page.locator('.app-cat-pill');
  const categoryCount = await categoryButtons.count();

  for (let i = 0; i < categoryCount; i += 1) {
    const category = normalizeNavLabel(await categoryButtons.nth(i).textContent());
    if (!category) continue;
    await clickCategory(page, category);
    const tabButtons = page.locator('.app-nav-tab');
    const tabCount = await tabButtons.count();
    for (let j = 0; j < tabCount; j += 1) {
      const tabLabel = normalizeNavLabel(await tabButtons.nth(j).locator('.app-nav-tab-label').textContent().catch(() => ''))
        || normalizeNavLabel(await tabButtons.nth(j).textContent());
      if (!tabLabel) continue;
      const key = `${category} > ${tabLabel}`;
      if (seen.has(key)) continue;
      seen.add(key);
      surfaces.push({ category, tab: tabLabel, key });
    }
  }

  report.surfaces = surfaces.map(surface => surface.key);
  return surfaces;
}

function isManualButton(label: string): boolean {
  return destructiveOrExternalPattern.test(label);
}

function isSafeButton(label: string): boolean {
  return safeClickPattern.test(label) && !isManualButton(label);
}

async function checkControlAccess(page: Page, report: VerificationReport, surface: Surface, locator: Locator) {
  const label = await visibleLabel(locator);
  report.totalButtonsSeen += 1;
  if (!await isInViewport(locator)) return;
  await locator.scrollIntoViewIfNeeded({ timeout: 700 }).catch(() => {});
  const box = await locator.boundingBox().catch(() => null);
  if (!box) {
    report.inaccessibleControls.push({ surface: surface.key, label, detail: 'Visible control has no bounding box.' });
    return;
  }
  if (box.x < -1 || box.y < -1 || box.x + box.width > VIEWPORT.width + 1 || box.y + box.height > VIEWPORT.height + 1) {
    const screenshot = await capture(page, report, `clipped-${surface.key}-${label}`);
    report.clippingFindings.push({ surface: surface.key, label, detail: `Control bounds ${JSON.stringify(box)} exceed ${report.viewport}.`, screenshot });
  }

  const disabled = await locator.isDisabled().catch(() => false);
  if (disabled) {
    report.manualVerification.push({ surface: surface.key, label, detail: 'Disabled control present; manual workflow/state verification may be required.' });
    return;
  }

  if (isManualButton(label)) {
    report.manualVerification.push({ surface: surface.key, label, detail: 'Potentially destructive, external, paid, file, or long-running action skipped by automation.' });
    return;
  }

  report.totalInteractionsTested += 1;
  await locator.click({ trial: true, timeout: 700 }).catch(async error => {
    const screenshot = await capture(page, report, `inaccessible-${surface.key}-${label}`);
    report.inaccessibleControls.push({ surface: surface.key, label, detail: String(error), screenshot });
  });
}

async function closeTransientUi(page: Page) {
  await page.keyboard.press('Escape').catch(() => {});
  const closeSelector = [
    '.about-close',
    '.asa-close',
    '.bee-voice-log__close',
    '.bee-weather-alert-close',
    '.brain-panel-close',
    '.clarity-gate__close',
    '.ide-onboarding-close',
    '.modal-close',
    '.model-select-panel-close',
    '.port-toast-close',
    '.risk-panel-close',
    '.savings-modal-close',
    '.skb-modal__close',
    '.ssw-close-btn',
    '.ttse-close',
    '.vqp-close',
    '.wl-modal__close',
  ].join(', ');
  const explicitCloseButtons = page.locator(closeSelector);
  const explicitCount = Math.min(await explicitCloseButtons.count().catch(() => 0), 6);
  for (let i = 0; i < explicitCount; i += 1) {
    const button = explicitCloseButtons.nth(i);
    if (await button.isVisible().catch(() => false)) await button.click({ force: true, timeout: 500 }).catch(() => {});
  }

  const closeButtons = page.getByRole('button', { name: /^(close|cancel|dismiss|\u00d7|\u2715|x)$/i });
  const roleCount = Math.min(await closeButtons.count().catch(() => 0), 6);
  for (let i = 0; i < roleCount; i += 1) {
    const button = closeButtons.nth(i);
    if (await button.isVisible().catch(() => false)) await button.click({ force: true, timeout: 500 }).catch(() => {});
  }
  await page.locator('.savings-modal-overlay, .wl-modal-overlay')
    .evaluateAll(elements => elements.forEach(element => (element as HTMLElement).click()))
    .catch(() => {});
  await page.locator('.savings-modal-overlay, .wl-modal-overlay').waitFor({ state: 'hidden', timeout: 1000 }).catch(() => {});
  await settle(page);
}

async function exerciseSafeButtons(page: Page, report: VerificationReport, surface: Surface) {
  const buttons = page.locator('button:visible, [role="button"]:visible, input[type="button"]:visible, input[type="submit"]:visible');
  const buttonCount = await buttons.count();
  for (let i = 0; i < buttonCount; i += 1) {
    const button = buttons.nth(i);
    if (!await button.isVisible().catch(() => false)) continue;
    await checkControlAccess(page, report, surface, button);
  }

  const safeButtons = page.locator('button:visible, [role="button"]:visible');
  const safeCount = Math.min(await safeButtons.count(), 80);
  for (let i = 0; i < safeCount; i += 1) {
    const button = safeButtons.nth(i);
    if (!await button.isVisible().catch(() => false)) continue;
    if (!await isInViewport(button)) continue;
    if (await button.isDisabled().catch(() => false)) continue;
    const label = await visibleLabel(button);
    if (!isSafeButton(label)) continue;
    await button.click({ timeout: 900 }).then(async () => {
      report.safeClicksPerformed += 1;
      await settle(page);
      await closeTransientUi(page);
    }).catch(async error => {
      const screenshot = await capture(page, report, `dead-button-${surface.key}-${label}`);
      report.deadButtons.push({ surface: surface.key, label, detail: String(error), screenshot });
    });
  }
}

async function auditSelects(page: Page, report: VerificationReport, surface: Surface) {
  const selects = page.locator('select:visible');
  const count = await selects.count();
  for (let i = 0; i < count; i += 1) {
    const select = selects.nth(i);
    const label = await visibleLabel(select);
    if (!await isInViewport(select)) continue;
    await select.scrollIntoViewIfNeeded({ timeout: 700 }).catch(() => {});
    const box = await select.boundingBox().catch(() => null);
    if (!box) {
      report.modalDropdownIssues.push({ surface: surface.key, label, detail: 'Visible select has no bounding box.' });
      continue;
    }
    if (box.x < -1 || box.y < -1 || box.x + box.width > VIEWPORT.width + 1 || box.y + box.height > VIEWPORT.height + 1) {
      const screenshot = await capture(page, report, `select-clipped-${surface.key}-${label}`);
      report.clippingFindings.push({ surface: surface.key, label, detail: `Select bounds ${JSON.stringify(box)} exceed ${report.viewport}.`, screenshot });
    }
    const optionCount = await select.locator('option').count().catch(() => 0);
    if (optionCount === 0) {
      report.modalDropdownIssues.push({ surface: surface.key, label, detail: 'Dropdown has no options.' });
    }
    await select.click({ trial: true, timeout: 1000 }).catch(async error => {
      const screenshot = await capture(page, report, `select-inaccessible-${surface.key}-${label}`);
      report.modalDropdownIssues.push({ surface: surface.key, label, detail: String(error), screenshot });
    });
  }
}

async function auditRouteState(page: Page, report: VerificationReport, surface: Surface) {
  const chatInput = page.locator('.chat-prompt-input:visible');
  const chatInputCount = await chatInput.count();
  if (surface.category.toLowerCase() === 'chat') {
    if (chatInputCount === 0) {
      report.stateLeaks.push({ surface: surface.key, label: 'Chat composer', detail: 'Chat surface did not show visible composer.' });
    } else {
      const placeholder = normalizeText(await chatInput.first().getAttribute('placeholder'));
      if (!/type your message/i.test(placeholder)) {
        const screenshot = await capture(page, report, `placeholder-${surface.key}`);
        report.placeholderLeaks.push({ surface: surface.key, label: 'Chat composer', detail: `Unexpected placeholder: ${placeholder}`, screenshot });
      }
      if (/video/i.test(placeholder)) {
        const screenshot = await capture(page, report, `video-placeholder-${surface.key}`);
        report.placeholderLeaks.push({ surface: surface.key, label: 'Chat composer', detail: `Video placeholder leaked into Chat: ${placeholder}`, screenshot });
      }
    }
  } else if (chatInputCount > 0) {
    const screenshot = await capture(page, report, `chat-state-leak-${surface.key}`);
    report.stateLeaks.push({ surface: surface.key, label: 'Chat composer', detail: 'Chat composer is visible on non-Chat surface.', screenshot });
  }

  const bodyText = normalizeText(await page.locator('body').textContent());
  const mockInvokeIndex = bodyText.toLowerCase().indexOf('mock: unhandled invoke command');
  if (mockInvokeIndex >= 0) {
    const screenshot = await capture(page, report, `visible-error-${surface.key}`);
    const detail = bodyText.slice(Math.max(0, mockInvokeIndex - 180), mockInvokeIndex + 320);
    report.failedRoutes.push({ surface: surface.key, label: 'Visible runtime error', detail, screenshot });
  }
}

async function traverseInternalNavigation(page: Page, report: VerificationReport, surface: Surface) {
  const internalSelectors = [
    '.settings-nav-item:not(.disabled)',
    '.col-nav__tab',
    '.pb-tab',
    '.manual-nav-item',
    '.agents-hub-card',
  ];

  for (const selector of internalSelectors) {
    const items = page.locator(`${selector}:visible`);
    const count = Math.min(await items.count().catch(() => 0), selector === '.manual-nav-item' ? 80 : 30);
    for (let i = 0; i < count; i += 1) {
      const item = items.nth(i);
      if (!await item.isVisible().catch(() => false)) continue;
      const label = await visibleLabel(item);
      if (isManualButton(label)) {
        report.manualVerification.push({ surface: surface.key, label, detail: `Skipped potentially side-effecting internal item ${selector}.` });
        continue;
      }
      await item.scrollIntoViewIfNeeded().catch(() => {});
      currentAuditSurface = `${surface.key} :: ${label}`;
      await item.click({ timeout: 2500 }).then(async () => {
        report.totalInteractionsTested += 1;
        await settle(page);
        await auditRouteState(page, report, { ...surface, key: `${surface.key} :: ${label}` });
      }).catch(async error => {
        const screenshot = await capture(page, report, `internal-nav-failure-${surface.key}-${label}`);
        report.deadButtons.push({ surface: surface.key, label, detail: String(error), screenshot });
      });

      if (selector === '.agents-hub-card') {
        await clickSurface(page, surface);
      }
    }
  }
}

async function auditSurface(page: Page, report: VerificationReport, surface: Surface, interactionMode: boolean) {
  currentAuditSurface = surface.key;
  await closeTransientUi(page);
  await clickSurface(page, surface);
  await capture(page, report, surface.key);
  await auditRouteState(page, report, surface);
  await auditSelects(page, report, surface);
  if (interactionMode) {
    await traverseInternalNavigation(page, report, surface);
    await exerciseSafeButtons(page, report, surface);
  }
  await closeTransientUi(page);
  report.routesPassed.push(surface.key);
}

function writeReport(report: VerificationReport) {
  const reportPath = path.join(OUT_DIR, `${slug(report.pass)}.json`);
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2), 'utf8');
}

function expectClean(report: VerificationReport) {
  expect(report.consoleErrors, 'console errors').toEqual([]);
  expect(report.pageErrors, 'page errors').toEqual([]);
  expect(report.unhandledRejections, 'unhandled promise rejections').toEqual([]);
  expect(report.failedRoutes, 'failed routes').toEqual([]);
  expect(report.clippingFindings, 'visual clipping/overflow findings').toEqual([]);
  expect(report.inaccessibleControls, 'inaccessible controls').toEqual([]);
  expect(report.deadButtons, 'dead buttons').toEqual([]);
  expect(report.placeholderLeaks, 'placeholder leaks').toEqual([]);
  expect(report.stateLeaks, 'state leaks').toEqual([]);
  expect(report.modalDropdownIssues, 'modal/dropdown issues').toEqual([]);
}

test.describe('Release verification recursive traversal', () => {
  test.describe.configure({ mode: 'serial' });
  test.setTimeout(900_000);

  test('Pass 1: recursive discovery only', async ({ page }) => {
    const report = makeReport('pass-1-discovery');
    await setupReleasePage(page, report);
    const surfaces = await discoverSurfaces(page, report);
    for (const surface of surfaces) {
      await auditSurface(page, report, surface, false);
      writeReport(report);
    }
    await collectUnhandled(page, report);
    writeReport(report);
    expect(report.surfaces.length).toBeGreaterThanOrEqual(20);
    expectClean(report);
  });

  test('Pass 2: full interaction traversal', async ({ page }) => {
    const report = makeReport('pass-2-interaction');
    await setupReleasePage(page, report);
    const surfaces = await discoverSurfaces(page, report);
    for (const surface of surfaces) {
      await auditSurface(page, report, surface, true);
      writeReport(report);
    }
    await collectUnhandled(page, report);
    writeReport(report);
    expect(report.totalButtonsSeen).toBeGreaterThan(50);
    expect(report.totalInteractionsTested).toBeGreaterThan(50);
    expectClean(report);
  });
});
