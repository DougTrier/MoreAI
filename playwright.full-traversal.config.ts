import { defineConfig, devices } from '@playwright/test';

const allowLivePaidE2e = process.env.MORE_AI_ALLOW_LIVE_PAID_E2E === '1';

const noMoneyEnv = {
  MORE_AI_E2E_NO_MONEY: allowLivePaidE2e ? '0' : '1',
  MORE_AI_DISABLE_PAID_PROVIDER_EXECUTION: allowLivePaidE2e ? '0' : '1',
  VITE_MORE_AI_E2E_NO_MONEY: allowLivePaidE2e ? '0' : '1',
};

Object.assign(process.env, noMoneyEnv);

export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: 0,
  workers: 1,
  reporter: [
    ['list'],
    ['html', { open: 'never', outputFolder: 'playwright-report-full-traversal' }],
  ],
  timeout: 2400000,
  use: {
    baseURL: 'http://localhost:1420',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
    navigationTimeout: 30000,
    actionTimeout: 15000,
    ...devices['Desktop Chrome'],
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
  webServer: {
    command: '.\\node_modules\\.bin\\vite.cmd --host 127.0.0.1 --port 1420 --strictPort',
    env: {
      ...process.env,
      ...noMoneyEnv,
    },
    url: 'http://localhost:1420',
    reuseExistingServer: true,
    timeout: 120000,
  },
});
