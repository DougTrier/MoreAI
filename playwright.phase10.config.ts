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
  reporter: 'list',
  timeout: 240000,
  use: {
    baseURL: 'http://localhost:1420',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    navigationTimeout: 60000,
    actionTimeout: 15000,
    ...devices['Desktop Chrome'],
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
});
