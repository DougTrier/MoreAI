import { expect, test, type Page } from '@playwright/test';
import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { navigateByEvent, setupApp } from './helpers';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCREENSHOTS_DIR = path.join(ROOT, 'Screenshots');
const VIDEOS_DIR = path.join(ROOT, 'Videos');
const RAW_VIDEO_DIR = path.join(VIDEOS_DIR, '.raw');
const FFMPEG_EXE = process.env.MORE_AI_FFMPEG || path.join(
  ROOT,
  'vendor',
  'ffmpeg-full-build',
  'ffmpeg-2026-06-15-git-44d082edc8-full_build',
  'bin',
  'ffmpeg.exe',
);
const VIEWPORT = { width: 1920, height: 1080 };
const VIDEO_TRIM_START_SECONDS = 20;
const VIDEO_LOOK_MS = 2400;
const VIDEO_CAPTION_MS = 4300;
const execFileAsync = promisify(execFile);

async function ensureMediaDirs() {
  await fs.mkdir(SCREENSHOTS_DIR, { recursive: true });
  await fs.mkdir(VIDEOS_DIR, { recursive: true });
  await fs.rm(RAW_VIDEO_DIR, { recursive: true, force: true });
  await fs.mkdir(RAW_VIDEO_DIR, { recursive: true });
}

async function convertToMp4(inputPath: string, outputPath: string) {
  await fs.access(FFMPEG_EXE);
  await execFileAsync(FFMPEG_EXE, [
    '-y',
    '-i',
    inputPath,
    '-ss',
    String(VIDEO_TRIM_START_SECONDS),
    '-vf',
    'scale=1920:-2:flags=lanczos',
    '-c:v',
    'libx264',
    '-preset',
    'medium',
    '-crf',
    '20',
    '-pix_fmt',
    'yuv420p',
    '-movflags',
    '+faststart',
    '-an',
    outputPath,
  ], { timeout: 120000 });
}

async function waitForVisualSettle(page: Page, extraMs = 1600) {
  await page.evaluate(async () => {
    const fonts = (document as any).fonts;
    if (fonts?.ready) {
      await fonts.ready.catch(() => undefined);
    }
    await Promise.all(Array.from(document.images).map((img) => {
      if (img.complete) return undefined;
      return new Promise<void>((resolve) => {
        img.addEventListener('load', () => resolve(), { once: true });
        img.addEventListener('error', () => resolve(), { once: true });
      });
    }));
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  });
  await page.waitForTimeout(extraMs);
}

async function waitForSurface(page: Page, extraMs = 1600) {
  await expect(page.locator('.workspace-loading')).toBeHidden({ timeout: 60000 });
  await expect(page.locator('body')).not.toContainText(/Trier OS\s*[-\u2014]\s*Critical UI Fault|ReferenceError:|Failed to fetch dynamically imported module/i, { timeout: 5000 });
  await waitForVisualSettle(page, extraMs);
}

async function capture(page: Page, fileName: string, extraMs = 1600) {
  await waitForSurface(page, extraMs);
  await page.screenshot({
    path: path.join(SCREENSHOTS_DIR, fileName),
    fullPage: false,
    animations: 'disabled',
    caret: 'hide',
  });
}

async function showTab(page: Page, tab: Parameters<typeof navigateByEvent>[1]) {
  await navigateByEvent(page, tab);
  await waitForSurface(page);
}

async function closeColosseumViewer(page: Page) {
  for (const selector of ['.col-bs2-close', '.bj2-header__close', '.col-mono-prem-close']) {
    const button = page.locator(selector).first();
    if (await button.isVisible().catch(() => false)) {
      await button.click();
      await waitForSurface(page, 1200);
      return;
    }
  }
}

async function captureColosseumGame(
  page: Page,
  gameName: string,
  matchTypeLabel: string,
  expectedSelector: string,
  fileName: string,
) {
  await showTab(page, 'colosseum');
  await expect(page.locator('.colosseum-workspace')).toBeVisible({ timeout: 30000 });
  const gameCard = page.locator('.col-game-card', { hasText: gameName }).first();
  await gameCard.scrollIntoViewIfNeeded();
  await gameCard.click();
  await expect(page.locator('.col-modal', { hasText: 'New Match' })).toBeVisible({ timeout: 10000 });
  const matchType = page.locator('.col-match-type-card', { hasText: matchTypeLabel }).first();
  await matchType.scrollIntoViewIfNeeded();
  await matchType.click();
  await page.getByTestId('colosseum-start-match-button').click();
  await expect(page.locator(expectedSelector)).toBeVisible({ timeout: 30000 });
  await capture(page, fileName, 2200);
  await closeColosseumViewer(page);
}

async function hideCaption(page: Page) {
  await page.evaluate(() => {
    const el = document.getElementById('github-media-caption');
    if (el) {
      el.textContent = '';
      el.style.display = 'none';
    }
  });
}

async function setCaption(page: Page, text: string, holdMs = VIDEO_CAPTION_MS) {
  await page.evaluate((caption) => {
    let el = document.getElementById('github-media-caption');
    if (!el) {
      el = document.createElement('div');
      el.id = 'github-media-caption';
      el.setAttribute('role', 'note');
      Object.assign(el.style, {
        position: 'fixed',
        left: '50%',
        bottom: '28px',
        transform: 'translateX(-50%)',
        maxWidth: '1180px',
        padding: '14px 22px',
        borderRadius: '10px',
        border: '1px solid rgba(255,255,255,0.28)',
        background: 'rgba(8, 11, 20, 0.88)',
        boxShadow: '0 18px 50px rgba(0,0,0,0.35)',
        color: '#fff',
        font: '600 28px/1.35 system-ui, -apple-system, BlinkMacSystemFont, Segoe UI, sans-serif',
        textAlign: 'center',
        zIndex: '2147483647',
        pointerEvents: 'none',
      });
      document.body.appendChild(el);
    }
    el.style.display = 'block';
    el.textContent = caption;
  }, text);
  await page.waitForTimeout(holdMs);
}

async function presentVideoScene(page: Page, caption: string) {
  await hideCaption(page);
  await waitForVisualSettle(page, VIDEO_LOOK_MS);
  await setCaption(page, caption);
  await hideCaption(page);
  await page.waitForTimeout(500);
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  await ensureMediaDirs();
});

test('capture README screenshots', async ({ page }) => {
  await page.setViewportSize(VIEWPORT);
  await page.addInitScript(() => {
    (window as any).__MORE_AI_E2E_IDE_AUDIT__ = true;
    (window as any).__MORE_AI_E2E_STRICT_NO_MONEY__ = true;
    localStorage.setItem('ide_center_view', 'editor');
  });
  await setupApp(page, { waitForWorkspace: false });
  await capture(page, 'screenshot-chat.png');

  await showTab(page, 'ide');
  await expect(page.getByTestId('ide-workspace')).toBeVisible({ timeout: 30000 });
  await capture(page, 'screenshot-ide.png');

  await showTab(page, 'music');
  await capture(page, 'screenshot-music-studio.png');

  await captureColosseumGame(page, 'Blackjack', 'Play Yourself vs Agent', '.col-bj-prem2', 'screenshot-blackjack.png');
  await captureColosseumGame(page, 'Battleship', 'You vs Computer', '.col-bs2-premium', 'screenshot-battleship.png');
  await captureColosseumGame(page, 'Monopoly', 'You vs CPU', '.col-mono-prem', 'screenshot-monopoly.png');

  await showTab(page, 'briefing');
  await capture(page, 'screenshot-morning-briefing.png');

  await showTab(page, 'openrouter');
  await capture(page, 'screenshot-openrouter.png');

  await showTab(page, 'mcp');
  await capture(page, 'screenshot-mcp.png');

  await showTab(page, 'metrics');
  await expect(page.getByTestId('metrics-workspace')).toBeVisible({ timeout: 30000 });
  await capture(page, 'screenshot-metrics.png');

  await showTab(page, 'ai');
  await expect(page.getByTestId('model-registry')).toBeVisible({ timeout: 30000 });
  const providerAdd = page.locator('.registry-provider-add').first();
  if (await providerAdd.isVisible().catch(() => false)) {
    await providerAdd.click();
  } else {
    await page.locator('.registry-add-btn').first().click();
  }
  await expect(page.locator('.modal-backdrop', { hasText: 'Add Model' }).first()).toBeVisible({ timeout: 10000 });
  await capture(page, 'screenshot-add-model.png');
});

test('capture captioned DugBee overview video', async ({ browser }) => {
  const context = await browser.newContext({
    viewport: VIEWPORT,
    recordVideo: {
      dir: RAW_VIDEO_DIR,
      size: VIEWPORT,
    },
  });
  const page = await context.newPage();
  await page.addInitScript(() => {
    (window as any).__MORE_AI_E2E_IDE_AUDIT__ = true;
    (window as any).__MORE_AI_E2E_STRICT_NO_MONEY__ = true;
    localStorage.setItem('ide_center_view', 'editor');
  });

  await setupApp(page, { waitForWorkspace: false });
  await presentVideoScene(page, 'Chat: choose a model and start working.');

  await showTab(page, 'ide');
  await expect(page.getByTestId('ide-workspace')).toBeVisible({ timeout: 30000 });
  await presentVideoScene(page, 'IDE: turn the conversation into real code.');

  await showTab(page, 'catalog');
  await presentVideoScene(page, 'Catalog: compare cost, capability, and hardware fit.');

  await showTab(page, 'music');
  await presentVideoScene(page, 'Music: create inside the same workspace.');

  await showTab(page, 'colosseum');
  await presentVideoScene(page, 'Colosseum: learn model behavior through play.');

  await showTab(page, 'manual');
  await presentVideoScene(page, 'Manual: keep help inside the application.');

  await page.close();
  await context.close();

  const rawFiles = (await fs.readdir(RAW_VIDEO_DIR))
    .filter((file) => file.toLowerCase().endsWith('.webm'))
    .map((file) => path.join(RAW_VIDEO_DIR, file));
  expect(rawFiles.length).toBeGreaterThan(0);
  const rawVideo = rawFiles[0];
  await fs.copyFile(rawVideo, path.join(VIDEOS_DIR, 'demo.webm'));
  await convertToMp4(rawVideo, path.join(VIDEOS_DIR, 'demo.mp4'));
});
